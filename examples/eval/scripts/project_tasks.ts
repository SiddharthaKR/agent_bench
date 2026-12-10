import { parseArgs } from "node:util";
import path from "node:path";
import { appendFile, copyFile, mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { loadConfig } from "../../../src/config.ts";
import { runAgent } from "../../../src/agent.ts";
import { createWorkflowRun } from "../../../src/workflow.ts";
import { runWorkflow } from "../../../src/index.ts";
import { resolveInWorkspace } from "../../../src/tools/paths.ts";
import { resolveWorkflowServer } from "../../../src/workflow-server.ts";
import { realExec } from "../../../src/tools/index.ts";
import type { AgentStep, VerificationSummary, Workflow, WorkflowRunState } from "../../../src/shared/api.ts";
import { summarizeChecks } from "../../../src/fpga/evidence.ts";
import { runProjectTask, type CheckResult } from "../src/project-tasks.ts";
import { spawnSync } from "node:child_process";
import { debugWorkflowForTask, gatedWorkflowVerdict, workflowClaim, failureLines, portsChanged, parseFileEdits, oneShotMessages } from "../src/debug-workflow.ts";
import { gatedVerdict, hashJson, type GateResult } from "../../../src/run-record.ts";
import { finalizeTrial, infrastructureLoss } from "../src/trial-outcome.ts";
import { candidateRevision } from "../../../src/factory/supervisor.ts";
import type { RequestAttempt } from "../../../src/trace-ledger.ts";
import { factoryUsage } from "../src/run-usage.ts";
import { randomUUID } from "node:crypto";
import { runOpenCodeTask } from "../src/opencode.ts";
import { isLmStudioServer } from "../../../src/speculative.ts";
import { globalSkillDirsForAgents } from "../../../src/skills.ts";
import { loadRossSetup, type RossSetup } from "../src/ross-setup.ts";
import { agentDirsFor, dataDirFromConfigLocal, loadWorkflowChoice, resolveAgentDir } from "../src/workflow-lookup.ts";
import { requestReply, extractCode } from "./verilog_eval_raw.mjs";
import { root, dataset, task as evalPrompt, judge, problemNames, ensureSplits } from "./verilog_eval_report.mjs";

const evalRoot = path.resolve(import.meta.dirname, "..");

const {values} = parseArgs({options:{
	source:{type:"string",multiple:true}, server:{type:"string"}, mode:{type:"string"}, opencodeModel:{type:"string"},
	agent:{type:"string",default:"fpga"}, ross:{type:"boolean",default:false}, workflow:{type:"string"},
	task:{type:"string",multiple:true}, repeats:{type:"string",short:"r",default:"1"}, split:{type:"string"},
	verilog:{type:"string"},seconds:{type:"string",short:"t"},limit:{type:"string",short:"n"},output:{type:"string"},
}});
const mode = values.mode;
const chosenAgent = values.agent;
if (!/^[\w-]+$/.test(chosenAgent)) throw Error(`Invalid --agent id: ${chosenAgent}`);
const useRoss = values.ross;
const workflowArg = values.workflow;
const repeats = Number(values.repeats);
const serverName = values.server ?? "";
const configLocalPath = process.env.AGENT_BENCH_CONFIG_LOCAL ?? path.join(root,"config.local.json");
const dataDir = dataDirFromConfigLocal(process.env.AGENT_BENCH_CONFIG_LOCAL);
const config = await loadConfig(root,process.env.AGENT_BENCH_CONFIG_LOCAL);
const configuredServer = config.servers[serverName];
const modelOverrides = JSON.parse(process.env.AGENT_BENCH_MODEL_OVERRIDES ?? "{}") as Record<string,unknown>;
const modelOverride = typeof modelOverrides[serverName] === "string" ? modelOverrides[serverName] as string : "";
const server = configuredServer && modelOverride ? {...configuredServer,model:modelOverride} : configuredServer;
if (!server || !mode || !["raw","harness","cheap","opencode"].includes(mode)) throw Error("Select a configured --server and --mode raw|harness|cheap|opencode.");
if (useRoss && mode !== "opencode") throw Error("--ross is for --mode opencode. To test Ross in Agent Bench, give your workflow an agent with Ross attached (Agents screen) and pass --workflow.");
if (workflowArg !== undefined && mode !== "harness") throw Error("--workflow works only with --mode harness.");
const rossSetup: RossSetup | undefined = useRoss
	? await loadRossSetup(configLocalPath, root)
	: undefined;
const selectedWorkflow = workflowArg !== undefined
	? await loadWorkflowChoice(workflowArg, { root, dataDir, knownServers: Object.keys(config.servers) })
	: undefined;
const lmStudio = isLmStudioServer(server);
const openCodeModel = values.opencodeModel ?? `${lmStudio ? "lmstudio" : "ollama"}/${server.model}`;
if (!Number.isInteger(repeats) || repeats < 1) throw Error("Invalid repeat count.");
const sources = new Map<string,string>();
if (values.split !== undefined && values.split !== "dev" && values.split !== "heldout") throw Error("Use --split dev or heldout.");
sources.set("rtl-debug", path.join(evalRoot,"fixtures","rtl-debug"));
sources.set("timing", path.join(evalRoot,"fixtures","timing"));
sources.set("hls", path.join(evalRoot,"fixtures","hls"));
for (const item of values.source ?? []) {
	const match = /^(pyrpl|rfsoc|rtl-debug|rtl-recovery|rtl-devcheck|rtl-accept|timing|hls|factory)=(.+)$/.exec(item);
	if (!match) throw Error("Expected --source project=path.");
	sources.set(match[1]!,path.resolve(match[2]!));
}
const suite = values.verilog ? "verilog-eval" : "project";
const parent = path.join(root,"runs",values.verilog ? "verilog-eval-cheap" : "project-tasks");
await mkdir(parent,{recursive:true});
const run = values.output ? path.resolve(values.output) : await mkdtemp(path.join(parent,new Date().toISOString().replace(/[:.]/g,"-")+"-"));
await mkdir(run,{recursive:true});
const agentsDirs = agentDirsFor(root, dataDir);
const globalSkillDirs = globalSkillDirsForAgents(agentsDirs);
const agentDirFor = async (id: string) => (await resolveAgentDir(id, root, dataDir)) ?? path.join(root, "agents", id);
const flow: Workflow = JSON.parse(await readFile(path.join(evalRoot,"workflows/cheap-first.json"),"utf8"));
interface EvalUsage { modelCalls: number; toolCalls: number; tokens: number; agents: string[]; agentAttempts?: { stepId?: string; server: string; model: string }[]; workflowStatus?: WorkflowRunState["status"]; hintFunnel?: WorkflowRunState["hintFunnel"]; factoryVerified?: boolean; verification?: VerificationSummary; openCodeStatus?: string;
	/** Where each request count comes from: a worker trace when there is one. Feeds the run record. */
	requestSources?: (RequestAttempt & { strategy?: string })[]; requestsIncomplete?: boolean; requestFlags?: string[];
	gates?: GateResult[]; requiredChecks?: string[]; deliveredRevision?: string; terminalReason?: string; promotionFailure?: string; promptHash?: string; maxSeconds?: number }

async function solve(workspace:string, prompt:string, files:string[], seconds:number, check:()=>Promise<CheckResult>, usage:EvalUsage, project?:string) {
	const traces = path.join(path.dirname(workspace),"traces");
	await mkdir(traces,{recursive:true});
	usage.promptHash = hashJson(prompt);
	usage.maxSeconds = seconds;
	const deadline = Date.now()+1000*seconds;
	const remaining = () => Math.max(0.01,(deadline-Date.now())/1000);
	const usedAgents = new Set<string>();
	const servers = Object.fromEntries(Object.entries(config.servers).map(([id, configured]) => {
		const model = modelOverrides[id];
		return [id, typeof model === "string" && model ? { ...configured, model } : configured];
	}));
	// Debug-workflow state: pre-repair design, one-shot outcome and first-failure evidence.
	const debug = {hook:undefined as ((step:AgentStep)=>Promise<{ok:boolean;text:string}>)|undefined,original:undefined as string|undefined,oneShotPassed:false,failures:"",note:""};
	const agent = async (task:string,signal?:AbortSignal,step?:AgentStep) => {
		if (step && debug.hook && (step.id === "oneshot" || step.id === "ports")) return debug.hook(step);
		if (step?.id === "repair") {
			if (debug.oneShotPassed) { debug.oneShotPassed = false; return {ok:true,text:"The one-shot repair already passes the reproducer; the tool loop is skipped."}; }
			if (debug.failures) task += "\n\nFirst failure evidence from the reproducer on the original design:\n"+debug.failures;
			if (debug.note) task += "\n\nEarlier attempt: "+debug.note;
		}
		const rawAgentId = step?.agent ?? chosenAgent;
		const agentId = !selectedWorkflow && rawAgentId === "fpga" ? chosenAgent : rawAgentId;
		if (!/^[\w-]+$/.test(agentId)) throw new Error(`Invalid workflow agent id: ${agentId}`);
		usedAgents.add(agentId);
		usage.agents = [...usedAgents];
		const route = resolveWorkflowServer(step, serverName, server!, servers);
		const result = await runAgent({workspace,task,server:route.server,serverName:route.id,commands:config.commands,agentDir:await agentDirFor(agentId),configLocalPath,mcpServers:config.mcpServers,globalSkillDirs,runsDir:traces,maxSeconds:Math.min(remaining(),step?.maxSeconds ?? (step?.server ? route.server.seconds : undefined) ?? Infinity),signal,skills:step?.skills,protect:step?.protect,overrides:{maxTurns:step?.maxTurns,tools:step?.tools},editPolicy:step?.editPolicy});
		const effective = { server: result.server ?? route.id, model: result.model ?? route.server.model };
		(usage.agentAttempts ??= []).push({ stepId: step?.id, ...effective });
		usage.modelCalls += result.modelCalls;
		usage.toolCalls += result.toolCalls;
		usage.tokens += result.outputTokens;
		(usage.requestSources ??= []).push({id:step?.id ?? "agent",traceDir:result.traceDir,modelCalls:result.modelCalls});
		usage.terminalReason = result.reason;
		return {ok:result.reason === "done",text:result.error ?? result.finalText,...effective};
	};
	const raw = async () => {
		let messages;
		if (!values.verilog) {
			const parts = await Promise.all(files.map(async file => file+"\n"+await readFile(path.join(workspace,file),"utf8")));
			messages = [{role:"system",content:"Return a JSON object mapping changed file paths to their complete new contents."},{role:"user",content:[prompt,...parts].join("\n\n")}];
		}
		const question = values.verilog ? await readFile(path.join(workspace,"spec.md"),"utf8") : prompt;
		usage.modelCalls++;
		(usage.requestSources ??= []).push({id:"raw",modelCalls:1});
		const reply = await requestReply(server!,question,remaining(),traces,messages);
		usage.tokens += reply.reply.usage?.completion_tokens ?? 0;
		if (reply.error) return {ok:false,text:reply.error};
		if (values.verilog) {
			const code = extractCode(reply.reply.text);
			if (!code) return {ok:false,text:"No module returned."};
			await writeFile(path.join(workspace,files[0]!),code);
		} else {
			let edits;
			try { edits = JSON.parse(reply.reply.text.trim().replace(/^\x60\x60\x60(?:json)?\s*|\s*\x60\x60\x60$/g,"")); }
			catch { return {ok:false,text:"Invalid JSON answer."}; }
			if (!edits || typeof edits !== "object" || Array.isArray(edits) || !Object.keys(edits).every(file => files.includes(file) && typeof edits[file] === "string")) return {ok:false,text:"Invalid file edits."};
			for (const file of Object.keys(edits)) await writeFile(path.join(workspace,file),edits[file]);
		}
		return {ok:true,text:"Answer saved."};
	};
	const runHarnessWorkflow = async (runId: string, workflow: Workflow, includeRaw = false) => {
		if (workflow.factory) {
			const state = await runWorkflow({
				root, configLocalPath, runsDir: path.join(path.dirname(workspace), "factory-runtime"),
				workflow: { ...workflow, factory: { ...workflow.factory, mode: "yolo" } },
				folder: workspace, task: prompt, server: serverName, model: server!.model,
				maxSeconds: seconds, signal: AbortSignal.timeout(Math.max(1, Math.ceil(remaining() * 1000))),
			});
			usage.workflowStatus = state.status;
			if (state.status === "failed" && state.factory?.promotionFailure) usage.promotionFailure = state.factory.promotionFailure;
			usage.hintFunnel = state.hintFunnel;
			usage.terminalReason = state.status;
			usage.verification = state.verification;
			const sources = (state.factory?.attempts ?? []).map(attempt => ({ id: attempt.stepId + "/" + attempt.strategy, traceDir: attempt.traceDir, modelCalls: attempt.modelCalls, strategy: attempt.strategy }));
			for (const attempt of state.factory?.attempts ?? []) {
				if (attempt.server && attempt.model) (usage.agentAttempts ??= []).push({ stepId: attempt.stepId, server: attempt.server, model: attempt.model });
				usedAgents.add(attempt.agent);
			}
			// Requests come from each worker's trace, so an aborted or timed-out worker without a summary still counts.
			const totals = await factoryUsage(sources);
			usage.modelCalls += totals.modelCalls;
			usage.toolCalls += totals.toolCalls;
			usage.tokens += totals.tokens;
			usage.requestSources = sources;
			usage.requestsIncomplete = totals.incomplete;
			usage.requestFlags = totals.flags;
			usage.agents = [...usedAgents];
			const candidate = state.factory?.promotedWorkspace ?? state.factory?.workspace;
			// A verified claim needs every required check passing on the revision that is delivered.
			usage.requiredChecks = state.factory?.requiredChecks ?? [];
			usage.gates = (state.factory?.checks ?? []).map(check => ({ id: check.stepId, passed: check.passed, revision: check.revision }));
			usage.deliveredRevision = candidate ? await candidateRevision(candidate).catch(() => undefined) : undefined;
			usage.factoryVerified = state.verifiedCandidate !== undefined && gatedVerdict({ claimed: true, required: usage.requiredChecks, gates: usage.gates, deliveredRevision: usage.deliveredRevision }).verified;
			if (candidate) for (const name of files) {
				const from = resolveInWorkspace(candidate, name);
				const to = resolveInWorkspace(workspace, name);
				if (!from.ok || !to.ok) throw Error(`Invalid scoring file ${name}`);
				await copyFile(from.abs, to.abs);
			}
			await writeFile(path.join(path.dirname(workspace), "workflow-state.json"), JSON.stringify(state, null, "\t") + "\n");
			return;
		}
		const handle = createWorkflowRun(runId, workflow, prompt, {
			workspace, exec: realExec, checkProblem: check,
			...(includeRaw ? { runSpecial: raw } : {}),
			runAgent: (step, task, signal) => agent(task, signal, step),
		});
		await new Promise<void>((resolve, reject) => {
			let recorded = false;
			handle.subscribe((event) => {
				if (event.type !== "state") return;
				if (!["done", "failed", "stopped"].includes(event.state.status) || recorded) return;
				recorded = true;
				const state: WorkflowRunState = event.state;
				usage.workflowStatus = state.status;
				usage.hintFunnel = state.hintFunnel;
				if (state.verification) usage.verification = state.verification;
				void writeFile(path.join(path.dirname(workspace), "workflow-state.json"), JSON.stringify(state, null, "\t") + "\n").then(() => resolve(), reject);
			});
			handle.start();
		});
	};
	if (mode === "harness") {
		if (selectedWorkflow) {
			const workflow: Workflow = {
				...selectedWorkflow,
				...(selectedWorkflow.vars?.design !== undefined && files[0]
					? { vars: { ...selectedWorkflow.vars, design: files[0] } }
					: {}),
				steps: selectedWorkflow.steps.filter((step) => step.type !== "judge"),
			};
			await runHarnessWorkflow(workflow.id, workflow, true);
			return;
		}
		const debugFlow = project === "rtl-debug" || project === "pyrpl"
			? debugWorkflowForTask({ project, files, seconds, check: { kind: "icarus", file: "tb.sv" } })
			: undefined;
		if (!debugFlow) { await agent(prompt); return; }
		const sh = (cmd:string,args:string[]) => spawnSync(cmd,args,{cwd:workspace,encoding:"utf8",timeout:60000});
		const vars = debugFlow.vars as Record<string,string>;
		debug.hook = async (step) => {
			const design = path.join(workspace,vars.design!);
			debug.original ??= await readFile(design,"utf8");
			if (step.id === "ports") {
				const change = portsChanged(debug.original,await readFile(design,"utf8"));
				if (!change) return {ok:true,text:"Module interface unchanged."};
				await writeFile(design,debug.original);
				debug.note = "your edit was reverted. "+change;
				return {ok:true,text:"Reverted: "+change};
			}
			if (step.id !== "oneshot") return {ok:true,text:"Nothing to do."};
			const before = sh("vvp",[".build/debug-reproducer.out"]);
			debug.failures = failureLines((before.stdout??"")+(before.stderr??"")).join("\n");
			const messages = oneShotMessages(vars.design!,debug.original,prompt,debug.failures,vars.reproducer!);
			usage.modelCalls++;
			(usage.requestSources ??= []).push({id:"oneshot",modelCalls:1});
			const route = resolveWorkflowServer(step, serverName, server!, servers);
			(usage.agentAttempts ??= []).push({ stepId: step.id, server: route.id, model: route.server.model });
			const reply = await requestReply(route.server,messages[1]!.content,Math.min(remaining(),step.maxSeconds ?? 90),traces,messages);
			usage.tokens += reply.reply?.usage?.completion_tokens ?? 0;
			if (reply.error) return {ok:true,text:reply.error};
			const edits = parseFileEdits(reply.reply.text,[vars.design!]);
			if (typeof edits === "string") return {ok:true,text:edits};
			const next = edits[vars.design!]!;
			const change = portsChanged(debug.original,next);
			if (change) { debug.note = "the one-shot rewrite was rejected. "+change; return {ok:true,text:change}; }
			await writeFile(design,next);
			const built = sh("iverilog",["-g2012","-o",".build/debug-oneshot.out",vars.design!,vars.reproducer!]);
			const ran = built.status === 0 ? sh("vvp",[".build/debug-oneshot.out"]) : undefined;
			const out = ran ? (ran.stdout??"")+(ran.stderr??"") : (built.stderr??"");
			if (ran?.status === 0 && !/^\s*FAIL\b/m.test(out) && !/\bTESTS? FAILED\b/.test(out)) { debug.oneShotPassed = true; return {ok:true,text:"The one-shot repair passes the reproducer."}; }
			await writeFile(design,debug.original);
			debug.note = "a one-shot rewrite did not pass: "+out.split(/\r?\n/).slice(0,4).join(" ").slice(0,300);
			return {ok:true,text:debug.note};
		};
		await runHarnessWorkflow("debug", debugFlow);
		return;
	}
	if (mode === "raw") { await raw(); return; }
	if (mode === "opencode") {
		const result = await runOpenCodeTask({workspace,prompt,model:openCodeModel,seconds:remaining(),providerBaseUrl:server!.baseUrl,lmStudio,ross:rossSetup});
		usage.openCodeStatus = result.status;
		usage.modelCalls += result.modelCalls;
		usage.toolCalls += result.toolCalls;
		usage.tokens += result.outputTokens;
		(usage.requestSources ??= []).push({id:"opencode",modelCalls:result.modelCalls});
		await writeFile(path.join(path.dirname(workspace),"opencode-output.txt"),result.text+"\n");
		return;
	}
	// Final scoring belongs to the caller, after agent access has ended.
	const workflow = {...flow,steps:flow.steps.filter(step=>step.type !== "judge")};
	const handle = createWorkflowRun("cheap",workflow,prompt,{
		workspace,exec:realExec,checkProblem:check,runSpecial:raw,runAgent:(step,task,signal)=>agent(task,signal,step),
	});
	await new Promise<void>((resolve,reject)=>{
		handle.subscribe(event=>{
			if(event.type !== "state") return;
			if(event.state.status === "done") resolve();
			if(event.state.status === "failed") reject(Error(event.state.log.join("\n")));
		});
		handle.start();
	});
}

const ids: {project:string; id:string; level:string}[] = [];
if (values.verilog) {
	const names = problemNames();
	const splits = ensureSplits(names);
	const level = values.verilog;
	if (level !== "all" && level !== "heldout" && level !== "dev") throw Error("Invalid split.");
	for (const id of (level === "all" ? names : splits[level]).slice(0,Number(values.limit ?? Infinity))) ids.push({project:"verilog",id,level:splits.dev.includes(id)?"dev":"heldout"});
} else {
	for (const project of sources.keys()) for (const item of await readdir(path.join(evalRoot,"tasks",project),{withFileTypes:true}).catch(()=>[])) {
		if (item.isDirectory() && (!values.task || values.task.includes(item.name) || values.task.includes(`${project}/${item.name}`))) {
			const manifest = JSON.parse(await readFile(path.join(evalRoot,"tasks",project,item.name,"task.json"),"utf8"));
			if (!values.split || manifest.split === values.split) ids.push({project,id:item.name,level:manifest.split ?? project});
		}
	}
	if (values.task?.some(id=>!ids.some(item=>item.id === id || `${item.project}/${item.id}` === id))) throw Error("Unknown task or missing --source.");
	if (values.limit !== undefined) {
		const limit = Number(values.limit);
		if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw Error("--limit must be an integer between 1 and 1000.");
		ids.splice(limit);
	}
}
if (!ids.length) throw Error("No tasks selected.");
const tsv = path.join(run,"results.tsv");
const setup = useRoss ? `${mode}+ross` : mode;
const workflowLabel = selectedWorkflow ? selectedWorkflow.id : "built-in";
await writeFile(path.join(run, "setup.json"), JSON.stringify({
	mode, workflow: selectedWorkflow ?? workflowLabel, server: serverName, model: server.model,
	seconds: values.seconds ?? null, tasks: ids, repeats, version: process.version,
}, null, 2) + "\n");
const columns = ["suite","level","task","server","model","mode","attempt","verdict","modelCalls","seconds","tokens","toolCalls","setup","workflow"] as const;
await writeFile(tsv,columns.join("\t")+"\n");
for (const {project,id,level} of ids) for(let attempt=1;attempt<=repeats;attempt++) {
	const folder = values.verilog
		? path.join(run,repeats===1?id:id+"-"+attempt)
		: path.join(run,project,repeats===1?id:id+"-"+attempt);
	const usage: EvalUsage = {modelCalls:0,toolCalls:0,tokens:0,agents:[]};
	const startedAt = new Date().toISOString();
	let result;
	if (values.verilog) {
		const workspace = path.join(folder,"work");
		await mkdir(path.join(workspace,"rtl"),{recursive:true});
		await copyFile(path.join(dataset,id+"_prompt.txt"),path.join(workspace,"spec.md"));
		const check = async () => {
			const text = judge(path.join(workspace,"rtl/TopModule.sv"),path.join(dataset,id+"_test.sv"),path.join(dataset,id+"_ref.sv"),path.join(folder,"judge"),config.commands as unknown as Record<string,string[]>);
			return {ok:text==="PASS",text};
		};
		const start = Date.now();
		await solve(workspace,evalPrompt,["rtl/TopModule.sv"],Number(values.seconds ?? server.seconds ?? 120),check,usage);
		const scored = await check();
		result = {verdict:scored.text,seconds:(Date.now()-start)/1000,text:scored.text};
	} else {
		if (values.seconds !== undefined && (!Number.isInteger(Number(values.seconds)) || Number(values.seconds) < 1 || Number(values.seconds) > 3600)) throw Error("--seconds must be an integer between 1 and 3600.");
		result = await runProjectTask({taskDir:path.join(evalRoot,"tasks",project,id),source:sources.get(project)!,folder},
			(workspace,prompt,task,check)=>solve(workspace,prompt,task.files,Number(values.seconds ?? task.seconds),check,usage,task.project));
		const debugProject = project === "rtl-debug" || project === "rtl-recovery" || project === "rtl-devcheck" || project === "rtl-accept" || project === "pyrpl"; // rtl-devcheck (E2.3) = stronger public checks, same private judge; rtl-recovery (E4, opt-in via --source) reuses the rtl-debug flow
		if (mode === "harness" && !result.verdict.startsWith("skipped:") && (selectedWorkflow || debugProject)) {
			const privateVerdict = result.verdict;
			const vars = selectedWorkflow ? (selectedWorkflow.vars ?? {}) : (debugWorkflowForTask({project:project === "pyrpl" ? "pyrpl" : "rtl-debug",files:[],seconds:0,check:{kind:"icarus",file:"tb.sv"}})?.vars ?? {});
			const claim = selectedWorkflow?.factory
				? { claim: usage.workflowStatus !== "done" ? "none" : usage.factoryVerified ? "verified" : "unverified",
					falseSuccess: usage.workflowStatus === "done" && usage.factoryVerified === true && privateVerdict !== "PASS" }
				: workflowClaim(vars,usage.workflowStatus,privateVerdict);
			result = {...result,privateVerdict,claim:claim.claim,falseSuccess:claim.falseSuccess,verdict:gatedWorkflowVerdict(privateVerdict,usage.workflowStatus),text:`WORKFLOW_${usage.workflowStatus?.toUpperCase() ?? "MISSING"}\n${result.text}`};
		}
		if (mode === "opencode") {
			const privateVerdict = result.verdict;
			const verdict = privateVerdict === "PASS" && usage.openCodeStatus === "done" ? "PASS" : "FAIL";
			result = {...result,privateVerdict,verdict,text:`OPENCODE_${usage.openCodeStatus?.toUpperCase() ?? "MISSING"}\n${result.text}`};
		}
	}
	if (!usage.verification) {
		const skipped = result.verdict.startsWith("skipped:");
		const firstLine = result.text.split(/\r?\n/).find((line) => line.trim())?.trim();
		usage.verification = summarizeChecks([{
			stepId: "private-check",
			name: "Held-out verification",
			kind: result.text.startsWith("COMPILE_ERROR") ? "compile" : "simulation",
			status: skipped ? "not_run" : result.verdict === "PASS" ? "pass" : "fail",
			command: "private-check",
			expectation: "success",
			ms: Math.round(result.seconds * 1000),
			...(!skipped && result.verdict !== "PASS" && firstLine ? { firstFailure: firstLine } : {}),
		}]);
	}
	const taskDir = path.join(evalRoot,"tasks",project,id);
	const hashFolder = async (dir:string|undefined) => dir ? candidateRevision(dir).catch(()=>undefined) : undefined;
	const claimed = "claim" in result ? result.claim === "verified" : result.verdict === "PASS";
	// A task with an independent judge (harness mode on a workflow or debug task) needs that verdict for a verified solve, whatever the workflow claimed.
	const judged = !values.verilog && mode === "harness" && !!(selectedWorkflow || project === "rtl-debug" || project === "rtl-recovery" || project === "rtl-devcheck" || project === "rtl-accept" || project === "pyrpl");
	const judgeRevisions = result as {deliveredFilesRevision?:string;judgedFilesRevision?:string};
	const independent = judged ? {required:true,verdict:"privateVerdict" in result ? String(result.privateVerdict) : result.verdict,deliveredRevision:judgeRevisions.deliveredFilesRevision,judgedRevision:judgeRevisions.judgedFilesRevision} : undefined;
	const outcome = finalizeTrial({
		runId:randomUUID(), startedAt, endedAt:new Date().toISOString(),
		sourceHash:values.verilog ? undefined : await hashFolder(sources.get(project)),
		fixtureHash:values.verilog ? hashJson(await readFile(path.join(dataset,id+"_prompt.txt"),"utf8")) : await hashFolder(taskDir),
		server:serverName, model:mode === "opencode" ? openCodeModel : server.model,
		modelDigest:server.model.match(/sha256:[a-f0-9]{64}/i)?.[0] ?? null,
		sampling:{temperature:server.temperature,maxTokens:server.maxTokens,think:server.think,timeScale:server.timeScale},
		toolMode:/gpt-oss/i.test(server.model) ? "native" : "text",
		promptHash:usage.promptHash, configHash:hashJson({mode,workflow:selectedWorkflow ?? workflowLabel,server:serverName,model:server.model,seconds:values.seconds ?? null}),
		budgets:{maxSeconds:usage.maxSeconds},
		flags:{cheapFirst:mode === "cheap" || !!selectedWorkflow?.steps.some(step=>step.type === "agent" && step.cheapFirst)},
		attempts:usage.requestSources ?? [],
		terminalReason:usage.terminalReason ?? usage.openCodeStatus ?? (result.verdict.startsWith("skipped:") ? "skipped" : "completed"),
		hintFunnel:usage.workflowStatus && usage.hintFunnel ? {...usage.hintFunnel,publicPass:usage.workflowStatus === "done" && (selectedWorkflow?.factory ? usage.factoryVerified === true : true),independentPass:"privateVerdict" in result ? result.privateVerdict === "PASS" : null} : undefined,
		claimed, requiredChecks:usage.requiredChecks, gates:usage.gates, deliveredRevision:usage.deliveredRevision,
		independent, completed:judged ? usage.workflowStatus === "done" : undefined,
		invalid:infrastructureLoss((usage.requestSources ?? []).map(source => source.traceDir), usage.promotionFailure),
		artifacts:["result.json","workflow-state.json","traces"],
	},result);
	const record = outcome.record;
	await writeFile(path.join(folder,"run-record.json"),JSON.stringify(record,null,"\t")+"\n");
	const row = {suite,level,task:id,runId:record.runId,verified:record.verdict.verified,server:serverName,model:mode === "opencode" ? openCodeModel : server.model,mode,setup,workflow:workflowLabel,agent:chosenAgent,attempt,...usage,...result,verdict:outcome.verdict,text:outcome.text,pass:outcome.pass,status:record.verdict.status,publicVerified:record.verdict.publicVerified,independent:record.verdict.independent};
	await writeFile(path.join(folder,"result.json"),JSON.stringify(row,null,"\t")+"\n");
	await appendFile(tsv,columns.map(k=>row[k]).join("\t")+"\n");
	console.log(id+" #"+attempt+" "+row.verdict+" "+row.seconds.toFixed(1)+" s"+("claim" in row ? " claim="+row.claim+(row.falseSuccess ? " FALSE-SUCCESS" : "") : ""));
}
console.log(run);
