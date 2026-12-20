import { createHash } from "node:crypto";
import { open, readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import type { Workflow, AgentStep } from "../shared/api.ts";
import type { FactoryAttempt, FactoryRunState } from "../shared/factory.ts";
import { resolveInWorkspace } from "../tools/paths.ts";
import { readTraceLedger, totalRequests } from "../trace-ledger.ts";

function digest(value: string): string {
	return createHash("sha256").update(value).digest("hex");
}

// Source artifacts belong in the candidate. Execution logs, Vivado work products
// and model traces are evidence storage and may change while a gate is running.
const ignored = new Set([".git", ".build", ".Xil", "node_modules", "runs"]);
export async function candidateRevision(workspace: string, exclude?: ReadonlySet<string>): Promise<string> {
	const hash = createHash("sha256");
	async function visit(folder: string): Promise<void> {
		const entries = await readdir(join(workspace, folder), { withFileTypes: true });
		entries.sort((a,b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
		for (const entry of entries) {
			const path = folder ? folder + "/" + entry.name : entry.name;
			if (entry.isDirectory()) {
				// REL3-A6: factory/reports/ holds the build check's own Vivado reports, evidence written by the check, not an input.
				if (!ignored.has(entry.name) && !/\.(runs|cache|sim)$/.test(entry.name) && path !== "factory/reports") await visit(path);
			} else if (entry.isFile()) {
				if (exclude?.has(path)) continue;
				const file = createHash("sha256");
				const handle = await open(join(workspace, path));
				try {
					for await (const data of handle.createReadStream({ autoClose: false })) file.update(data);
				} finally {
					// Publication can rename the directory as soon as this revision is returned.
					await handle.close();
				}
				hash.update(JSON.stringify([path, file.digest("hex")]));
			} else {
				throw new Error(`Factory input is not a regular file or directory: ${path}`);
			}
		}
	}
	await visit("");
	return hash.digest("hex");
}

function stringList(values: unknown): string[] {
	if (!Array.isArray(values) || !values.every(v => typeof v === "string" && v.trim())) throw new Error("Factory checks must be an array of step IDs.");
	return [...new Set(values)];
}

export async function initializeFactory(workspace: string, workflow: Workflow, restored?: FactoryRunState, defaultServer?: string, endpoints?: Readonly<Record<string,string>>, timeScale = 1): Promise<FactoryRunState> {
	const file = resolveInWorkspace(workspace, workflow.factory!.goal);
	if (!file.ok) throw new Error(file.text);
	const content = await readFile(file.abs, "utf8");
	const goal = JSON.parse(content);
	const goalHash = digest(content);
	if (restored && goalHash !== restored.goalHash) throw new Error("The protected factory goal changed. Start a new run with the revised requirements.");
	const declared = stringList(goal.goalChecks ?? goal.gates ?? []);
	const requiredChecks = new Set([...declared, ...workflow.steps.filter(s => s.enabled !== false).flatMap(s => s.goalChecks ?? [])]);
	if (!Array.isArray(goal.requirements) || !goal.requirements.length) throw new Error("The factory goal requires at least one requirement.");
	const ids = new Set<string>();
	const defaultChecks = [...requiredChecks];
	const requirements = goal.requirements.map((r: {id?: unknown; text?: unknown; checks?: unknown}) => {
		if (!r || typeof r.id !== "string" || !r.id.trim() || ids.has(r.id) || typeof r.text !== "string" || !r.text.trim()) throw new Error("Each factory requirement needs a unique ID and a description.");
		ids.add(r.id);
		const checks = stringList(r.checks ?? defaultChecks);
		if (!checks.length) throw new Error(`No checks declared for requirement ${r.id}.`);
		for (const id of checks) requiredChecks.add(id);
		return {id:r.id, text:r.text, checks};
	});
	for (const id of requiredChecks) {
		if (!workflow.steps.some(s => s.id === id && s.type === "command" && s.enabled !== false)) throw new Error(`Unknown or disabled factory goal check: ${id}`);
	}
	const revision = await candidateRevision(workspace);
	if (restored) {
		for (const attempt of restored.attempts) if (attempt.status === "running") {
			attempt.status = "interrupted";
			// The worker's summary is gone with the process. Its trace still says how many requests were sent.
			recordRequests(attempt);
		}
		const resumed = {...restored, workspace, revision};
		sumRequests(resumed);
		return resumed;
	}
	const project = JSON.parse(await readFile(join(workspace, "project.json"), "utf8").catch(error => {
		if (error.code === "ENOENT") return "{}";
		throw error;
	}));
	const config = project.factory ?? {};
	const servers = new Set<string>();
	const addresses = new Set<string>();
	for (const id of [defaultServer, ...stringList(config.servers ?? [])]) {
		if (!id) continue;
		if (endpoints && !Object.hasOwn(endpoints, id)) throw new Error(`Unknown factory server ${id}.`);
		const endpoint = (endpoints?.[id] ?? id).replace(/\/+$/, "");
		if (addresses.has(endpoint)) continue;
		servers.add(id);
		addresses.add(endpoint);
	}
	const wallSeconds = Math.ceil((config.wallSeconds ?? 8 * 3600) * timeScale);
	const maxAttempts = config.maxAttempts ?? factoryLadder.length;
	if (!Number.isSafeInteger(wallSeconds) || wallSeconds <= 0 || !Number.isSafeInteger(maxAttempts) || maxAttempts <= 0) throw new Error("Factory wallSeconds and maxAttempts must be positive integers.");
	const workflowFacts = workflow.factory!.facts ?? [];
	const facts = [...(Array.isArray(project.facts) ? project.facts : []).filter((f: {id?: unknown}) => !workflowFacts.some(w => w.id === f?.id)), ...workflowFacts];
	const resolvedFacts: {id:string; value:string; source:string}[] = [];
	const missingFacts: string[] = [];
	for (const fact of facts) {
		if (!fact || typeof fact.id !== "string" || typeof fact.source !== "string" || typeof fact.pattern !== "string") throw new Error("Each project fact needs id, source, and pattern strings.");
		const source = resolveInWorkspace(workspace, fact.source);
		if (!source.ok) { missingFacts.push(fact.id); continue; }
		const text = await readFile(source.abs, "utf8").catch(() => "");
		const match = new RegExp(fact.pattern).exec(text);
		const value = match?.[1]?.trim();
		if (value) resolvedFacts.push({id:fact.id,value,source:fact.source}); else missingFacts.push(fact.id);
	}
	return {workspace, revision, servers:[...servers], deadline:Date.now() + wallSeconds*1000, maxAttempts, goalHash, requirements, requiredChecks:[...requiredChecks], checks:[], attempts:[], facts:resolvedFacts, missingFacts};
}

/** Set the attempt's request count from its trace. Assigned, never added, so doing it twice cannot double count. */
export function recordRequests(attempt: FactoryAttempt): void {
	const ledger = readTraceLedger(attempt.traceDir);
	if (ledger.exists && ledger.requests !== null) attempt.modelCalls = ledger.requests;
}

/** Total requests over all attempts, from traces first and saved counts second. Unknown counts flag the total incomplete. */
export function sumRequests(factory: FactoryRunState): void {
	const total = totalRequests(factory.attempts.map(a => ({id: a.stepId + "/" + a.strategy, traceDir: a.traceDir, modelCalls: a.modelCalls})));
	factory.modelCalls = total.total;
	if (total.incomplete) factory.requestsIncomplete = true; else delete factory.requestsIncomplete;
}

export function missingFactoryChecks(factory: FactoryRunState, round: number): string[] {
	return factory.requiredChecks.filter(id => {
		const latest = factory.checks.findLast(check => check.stepId === id && check.round === round);
		return !latest?.passed || latest.revision !== factory.revision;
	});
}

export function classifyFailure(message: string): FactoryAttempt["failureClass"] {
	if (/timed out|unavailable|ECONN|fetch failed|not installed|license|licence/i.test(message)) return "infrastructure";
	if (/ambiguous|missing requirement|conflicting requirements/i.test(message)) return "specification";
	return "engineering";
}

export const factoryLadder = ["initial", "focused retry", "fresh replica", "independent diagnosis", "alternate model"] as const;

export function beginAttempt(state: FactoryRunState, step: AgentStep, task: string, round: number, strategy: string): FactoryAttempt {
	const configHash = digest(JSON.stringify({...step, task}));
	const fingerprint = digest(JSON.stringify([step.id, configHash, state.revision, strategy]));
	const attempt: FactoryAttempt = {stepId:step.id, round, strategy, configHash, fingerprint, revision:state.revision, server:step.server, model:step.model, agent:step.agent, skills:step.skills, tools:step.tools, task, startedAt:new Date().toISOString(), status:"running"};
	state.attempts.push(attempt);
	return attempt;
}

export interface DispatchHooks { onTrace(traceDir: string): void }
interface AgentResult { ok: boolean; text: string; server?: string; model?: string; modelCalls?: number; agentContext?: {traceDir: string}; limit?: "time" | "turns"; stop?: "reply_limit" | "model_server" }

function serverStop(base: AgentStep, result: AgentResult): AgentResult {
	return {...result, ok:false, text:`Model server failed during ${base.name}; no further repair attempts were made. ${result.text}`};
}

export async function runSupervisedAgent<T extends AgentResult>(factory: FactoryRunState, base: AgentStep, task: string, round: number, servers: readonly string[], defaultServer: string | undefined, signal: AbortSignal, changed: () => void, dispatch: (step: AgentStep, task: string, hooks?: DispatchHooks) => Promise<T>): Promise<T | AgentResult> {
	const routes = servers.filter(server => server !== (base.server ?? defaultServer));
	const ladder = base.takeover || base.cheapFirst ? factoryLadder : ["initial"];
	const previous = factory.attempts.filter(a => a.stepId === base.id);
	const limit = Math.min(ladder.length, factory.maxAttempts);
	// Each workflow round gives the step its own bounded ladder; the run stays bounded by the workflow's round budget.
	let start = base.cheapFirst ? 0 : base.takeover ? Math.min(previous.filter(attempt => attempt.round === round && attempt.round >= (factory.repairStartRound ?? 0)).length, limit - 1) : 0;
	if (base.cheapFirst) {
		const attempt = beginAttempt(factory, {...base, takeover:undefined}, task, round, "cheap first");
		changed();
		let cheap: T | AgentResult;
		try {
			cheap = await dispatch({...base, takeover:undefined}, task, {onTrace: dir => { attempt.traceDir = dir; changed(); }});
		} catch (error) {
			attempt.endedAt = new Date().toISOString(); attempt.status = signal.aborted ? "interrupted" : "failed";
			recordRequests(attempt); sumRequests(factory); changed();
			throw error;
		}
		attempt.endedAt = new Date().toISOString(); attempt.status = cheap.ok ? "passed" : "failed"; attempt.message = cheap.text.slice(0,3000);
		attempt.server = cheap.server ?? base.server; attempt.model = cheap.model ?? base.model;
		attempt.traceDir = cheap.agentContext?.traceDir ?? attempt.traceDir;
		if (cheap.modelCalls !== undefined) attempt.modelCalls = cheap.modelCalls;
		recordRequests(attempt); sumRequests(factory); changed();
		if (cheap.ok || cheap.limit) return cheap;
		if (cheap.stop === "model_server") { attempt.failureClass = "infrastructure"; changed(); return serverStop(base, cheap); }
		start = 1;
	}
	let last = previous.at(-1)?.message ?? "";
	for (let index = start; index < limit; index++) {
		signal.throwIfAborted();
		const strategy = ladder[index]!;
		const alternate = strategy === "independent diagnosis" || strategy === "alternate model";
		if (alternate && !routes.length) break;
		const diagnosis = strategy === "independent diagnosis";
		const independentRole = ["verifier", "testbench", "factory-testbench"].includes(base.agent);
		const server = alternate ? routes[0] : base.server ?? (independentRole ? routes[0] : undefined);
		const settings = {...base, server, model: alternate ? undefined : base.model, escalate: []};
		if (diagnosis) {
			settings.agent = "verifier";
			settings.tools = ["read_file"];
			settings.skills = [];
		}
		let prompt = task;
		if (diagnosis) prompt = "Read-only diagnosis. Explain the cause and recommend the smallest discriminating check.\nTask: " + task;
		if (index) prompt += `\n\nSupervisor strategy: ${strategy}.\nLast observation: ${last.slice(0, 3000)}`;
		const attempt = beginAttempt(factory, settings, prompt, round, strategy);
		changed();
		let result: AgentResult;
		try {
			result = await dispatch(settings, prompt, {onTrace: dir => { attempt.traceDir = dir; changed(); }});
		} catch (error) {
			result = {ok:false, text: error instanceof Error ? error.message : String(error)};
		}
		if (signal.aborted) {
			attempt.status = "interrupted";
			attempt.endedAt = new Date().toISOString();
			if (result.modelCalls !== undefined) attempt.modelCalls = result.modelCalls;
			attempt.traceDir = result.agentContext?.traceDir ?? attempt.traceDir;
			recordRequests(attempt); sumRequests(factory); changed();
			signal.throwIfAborted();
		}
		attempt.endedAt = new Date().toISOString();
		attempt.status = result.ok ? "passed" : "failed";
		attempt.message = result.text.slice(0, 3000);
		attempt.server = result.server ?? settings.server;
		attempt.model = result.model ?? settings.model;
		attempt.traceDir = result.agentContext?.traceDir ?? attempt.traceDir;
		if (result.modelCalls !== undefined) attempt.modelCalls = result.modelCalls;
		recordRequests(attempt); sumRequests(factory);
		if (!result.ok) attempt.failureClass = result.stop === "model_server" ? "infrastructure" : classifyFailure(result.text);
		changed();
		last = attempt.message;
		if ((result.ok || result.limit) && !diagnosis) return result as T;
		// REL3-A6 d2-1/d2-2: a failed model server would fail every rung the same way and is no evidence about the work.
		if (result.stop === "model_server") return serverStop(base, result);
		// REL3-A6: replies that ran out of output tokens would recur in a fresh worker on the same model and
		// settings. Go straight to a configured alternate model as its own attempt, or stop with the diagnostic.
		if (result.stop === "reply_limit") {
			const alternate = ladder.indexOf("alternate model" as never);
			if (routes.length && alternate > index && alternate < limit) { index = alternate - 1; continue; }
			return result as T;
		}
	}
	return {ok:false, text:`Factory attempts exhausted for ${base.name}. ${last}`};
}
