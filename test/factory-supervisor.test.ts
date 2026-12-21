import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentStep, Workflow, WorkflowStep } from "../src/shared/api.ts";
import { createWorkflowRun, type WorkflowDeps } from "../src/workflow.ts";
import { initializeFactory } from "../src/factory/supervisor.ts";
import { validateWorkflow } from "../src/workflow.ts";

let workspace: string;
const goal = {requirements:[{id:"data",text:"Preserve every input sample",checks:["sim"]}]};
beforeEach(async () => {
	workspace = await mkdtemp(join(tmpdir(), "factory-supervisor-"));
	await writeFile(join(workspace,"goal.json"), JSON.stringify(goal));
	await writeFile(join(workspace,"project.json"), JSON.stringify({factory:{servers:["alias","backup"]}}));
});
afterEach(() => rm(workspace, {recursive:true, force:true}));
const worker: WorkflowStep = {id:"fix", type:"agent", name:"Fix", agent:"fpga", task:"fix counter", takeover:"default"};
const check: WorkflowStep = {id:"sim", type:"command", name:"Simulate", command:["sim"]};
function create(steps: WorkflowStep[], runAgent: WorkflowDeps["runAgent"], exec?: WorkflowDeps["exec"], restore?: import("../src/shared/api.ts").WorkflowRunState) {
	const workflow: Workflow = {id:"factory",name:"Factory",task:"test",vars:{},factory:{version:1,mode:"yolo",goal:"goal.json"},steps};
	return createWorkflowRun("test",workflow,"test",{workspace,factoryCandidate:true,workerOutputs:step=>(step.outputs ?? []).flatMap(port=>port.path ? [port.path] : []),knownServers:["primary","alias","backup"],defaultServer:"primary",serverEndpoints:{primary:"one",alias:"one/",backup:"two"},runAgent,exec:exec ?? (async()=>({code:0,stdout:"passed",stderr:"",timedOut:false,notFound:false}))},{restore});
}
async function finish(run: ReturnType<typeof create>) {
	run.start();
	await vi.waitFor(() => expect(["done","failed"]).toContain(run.state.status),{timeout:5000});
	return run.state;
}
it("takes over after a failed focused retry, isolates diagnosis, and requires command evidence", async () => {
	const calls: string[] = [];
	const run = create([worker,check],async (step) => {
		calls.push(step.server!);
		if (step.agent === "verifier") expect(step.tools).toEqual(["read_file"]);
		return {ok:step.server === "backup",text:"test failure",server:step.server,model:step.server === "backup" ? "B" : "A",modelCalls:2};
	});
	const result = await finish(run);
	expect(result.status,result.log.join("\n")).toBe("done");
	expect(calls.map(server => server ?? "primary")).toEqual(["primary","primary","primary","backup","backup"]);
	expect(result.factory?.attempts.map(a=>a.strategy)).toEqual(["initial","focused retry","fresh replica","independent diagnosis","alternate model"]);
	expect(result.factory?.attempts.map(a => a.modelCalls)).toEqual([2, 2, 2, 2, 2]);
	expect(result.factory?.modelCalls).toBe(10);
	expect(result.verifiedCandidate?.checkStepIds).toEqual(["sim"]);
});

it("records resolved project facts and tries the cheap worker before its supervised fallback", async () => {
	await writeFile(join(workspace, "checks.tcl"), "synth_design -part xc-test\n");
	await writeFile(join(workspace, "project.json"), JSON.stringify({ factory:{servers:["alias","backup"]}, facts:[{id:"part",source:"checks.tcl",pattern:"-part\\s+(\\S+)"}] }));
	const calls:string[]=[];
	const step={...worker,cheapFirst:true};
	const result=await finish(create([step,check],async(_step,_task)=>{calls.push(_step.server??"primary"); return {ok:calls.length>1,text:"attempt",server:"primary",modelCalls:1};}));
	expect(result.status).toBe("done");
	expect(result.factory?.facts).toEqual([{id:"part",value:"xc-test",source:"checks.tcl"}]);
	expect(result.factory?.attempts[0]?.strategy).toBe("cheap first");
	expect(result.factory?.attempts[1]?.strategy).toBe("focused retry");
});

it("scales the factory wall budget from the selected model profile", async () => {
	await writeFile(join(workspace,"project.json"), JSON.stringify({factory:{wallSeconds:30,servers:["alias","backup"]}}));
	const workflow:Workflow={id:"factory",name:"Factory",task:"test",vars:{},factory:{version:1,mode:"yolo",goal:"goal.json"},steps:[worker,check]};
	const state=await initializeFactory(workspace,workflow,undefined,"primary",{primary:"one",alias:"one/",backup:"two"},2);
	expect(state.deadline-Date.now()).toBeGreaterThan(55_000);
});

it("stops before workers when a required project fact cannot be resolved", async () => {
	await writeFile(join(workspace, "project.json"), JSON.stringify({ factory:{servers:["alias","backup"]}, facts:[{id:"part",source:"missing.tcl",pattern:"-part\\s+(\\S+)"}] }));
	const runAgent=vi.fn(async()=>({ok:true,text:"should not run"}));
	const result=await finish(create([worker,check],runAgent));
	expect(result.status).toBe("failed");
	expect(result.log.join(" ")).toContain("Missing required project facts: part");
	expect(result.factory?.missingFacts).toEqual(["part"]);
	expect(runAgent).not.toHaveBeenCalled();
});

it("includes opt-in VCD evidence without treating a trace change as a new diagnostic", async () => {
	await mkdir(join(workspace, "runs"));
	const wave = join(workspace, "runs", "sim.vcd");
	const prompts:string[]=[];
	const steps:WorkflowStep[]=[worker,{...check,vcd:"runs/sim.vcd",onFail:{goTo:"fix",maxRounds:3}}];
	let calls=0;
	const run = create(steps, async (_step, prompt) => {
		prompts.push(prompt);
		return { ok: true, text: "repaired" };
	}, async () => {
		const failed = ++calls < 3;
		await writeFile(wave, `$timescale 1ns $end\n$var wire 1 ! clk $end\n$enddefinitions $end\n#5\n${calls === 1 ? 1 : 0}!\n`);
		return { code: failed ? 1 : 0, stdout: "", stderr: failed ? "ERROR: Assertion failed at time 5" : "", timedOut: false, notFound: false };
	});
	const result=await finish(run);
	expect(result.status,result.log.join("\n")).toBe("done");
	expect(prompts[1]).toContain("5 (failure) | 1");
	expect(prompts.at(-1)).toContain("VCD trace near time 5");
	expect(prompts.at(-1)).toContain("5 (failure) | 0");
	expect(prompts.at(-1)).toContain("same failure repeated");
});
it("invalidates a passing gate when a later step edits candidate source", async () => {
	const run = create([check,worker],async()=>{await writeFile(join(workspace,"counter.sv"),"new implementation"); return {ok:true,text:"written"};});
	const result = await finish(run);
	expect(result.status).toBe("failed");
	expect(result.verifiedCandidate).toBeUndefined();
	expect(result.log.join(" ")).toContain("fresh passing evidence for: sim");
});
it("refuses a silently weakened protected goal", async () => {
	const run = create([worker,check],async()=>{await writeFile(join(workspace,"goal.json"),JSON.stringify({...goal, altered:true})); return {ok:true,text:"changed"};});
	const result = await finish(run);
	expect(result.status).toBe("failed");
	expect(result.log.join(" ")).toContain("protected factory goal changed");
});

it("recovers one matching complete HDL module from an unsaved reply", async () => {
	await writeFile(join(workspace, "counter.sv"), "module counter; endmodule\n");
	const step = { ...worker, outputs: [{ name: "counter", kind: "hdl_source" as const, path: "counter.sv" }] };
	const run = create([step, check], async () => ({ ok: true, text: "Here is the module:\nmodule counter(input logic clk);\nendmodule" }));
	const result = await finish(run);
	expect(result.status).toBe("done");
	expect(await import("node:fs/promises").then(fs => fs.readFile(join(workspace, "counter.sv"), "utf8"))).toContain("input logic clk");
	expect(result.log.join("\n")).toContain("recovered code from the reply");
});

it.each([{ protect: ["counter.sv"] }, { tools: ["read_file"] }])("honors edit permissions when recovering an unsaved HDL reply (%j)", async permissions => {
	const original = "module counter; endmodule\n";
	await writeFile(join(workspace, "counter.sv"), original);
	const step = { ...worker, ...permissions, outputs: [{ name: "counter", kind: "hdl_source" as const, path: "counter.sv" }] };
	const result = await finish(create([step, check], async () => ({ ok: true, text: "module counter(input logic clk); endmodule" })));
	expect(await import("node:fs/promises").then(fs => fs.readFile(join(workspace, "counter.sv"), "utf8"))).toBe(original);
	expect(result.log.join("\n")).not.toContain("recovered code from the reply");
});

it("resumes an exhausted check at its declared repair with the failure and a fresh round", async () => {
	const steps = [worker, { ...check, onFail: { goTo: "fix", maxRounds: 1 } }];
	const failed = create(steps, async () => ({ ok: true, text: "first edit" }),
		async () => ({ code: 1, stdout: "", stderr: "count is driven by the DUT", timedOut: false, notFound: false }));
	const saved = await finish(failed);
	expect(saved.status).toBe("failed");
	const prompts: string[] = [];
	const resumed = create(steps, async (_step, prompt) => {
		prompts.push(prompt);
		return { ok: true, text: "repaired" };
	}, undefined, saved);
	resumed.resume();
	await vi.waitFor(() => expect(resumed.state.status).toBe("done"), { timeout: 5000 });
	expect(prompts).toEqual([expect.stringContaining("count is driven by the DUT")]);
	expect(resumed.state.factory?.checks.map(c => [c.round, c.passed])).toEqual([[1, false], [2, true]]);
});

it("retains the round when resuming an interrupted check", async () => {
	const steps = [worker, { ...check, onFail: { goTo: "fix", maxRounds: 1 } }];
	let started = false;
	const interrupted = create(steps, async () => ({ ok: true, text: "edit" }),
		async (_program, _args, options) => {
			started = true;
			await new Promise<void>(resolve => options.signal!.addEventListener("abort", () => resolve(), { once: true }));
			return { code: null, stdout: "", stderr: "", timedOut: false, notFound: false };
		});
	interrupted.start();
	await vi.waitFor(() => expect(started).toBe(true));
	interrupted.stop();
	const workerShouldBeKept = vi.fn();
	const resumed = create(steps, workerShouldBeKept, undefined, interrupted.state);
	resumed.resume();
	await vi.waitFor(() => expect(resumed.state.status).toBe("done"));
	expect(workerShouldBeKept).not.toHaveBeenCalled();
	expect(resumed.state.round).toBe(1);
});

it.each([
	["adapter.sv", false, (path: string) => `# if {bad} { error "routing script" }\nNumber of Failed Nets = 2\nERROR: [Synth 8-36] invalid declaration [${path}:2]`],
	["io_stage.vhd", true, (path: string) => `${path}:1:1:warning: old library\n${path}:2:4: missing ";"`],
] as const)("routes a failed build for %s to its declared owner and verifies the repaired revision", async (filename, dag, diagnostic) => {
	const file = join(workspace, filename);
	await writeFile(file, "starter\nbad declaration\n");
	const board: WorkflowStep = {
		...worker, id: "integrate", name: "Integrate",
		...(dag ? { dependsOn: ["fix"] } : {}),
		outputs: [{ name: "wrapper", kind: "hdl_source", path: filename }],
	};
	const build: WorkflowStep = {
		...check, ...(dag ? { dependsOn: [board.id] } : {}),
		onFail: { goTo: "fix", maxRounds: 3, routeByOutput: true },
	};
	const calls: { id: string; prompt: string }[] = [];
	const run = create([worker, board, build], async (step, prompt) => {
		calls.push({id:step.id,prompt});
		if (calls.length === 3) await writeFile(file, "starter\ncorrect declaration\n");
		return { ok: true, text: "saved" };
	}, async () => ({
		code: calls.length === 2 ? 1 : 0,
		stderr: calls.length === 2 ? diagnostic(file) : "", stdout: "", notFound: false, timedOut: false,
	}));
	const result = await finish(run);
	expect(result.status, result.log.join("\n")).toBe("done");
	expect(calls.map(call => call.id)).toEqual(["fix", "integrate", "integrate"]);
	expect(calls.at(-1)?.prompt).toContain(`Reported source: ${filename}:2`);
	expect(calls.at(-1)?.prompt).toContain("2: bad declaration");
	expect(result.factory?.checks.map(c => [c.round, c.passed])).toEqual([[1, false], [2, true]]);
	expect(result.factory?.checks[0]?.revision).not.toBe(result.factory?.revision);
	expect(result.verifiedCandidate?.round).toBe(2);
});

it.each(["ambiguous output", "unowned diagnostic", "earlier required check"] as const)("uses the configured fallback for %s", async reason => {
	await writeFile(join(workspace, "wrapper.sv"), "module wrapper; endmodule\n");
	if (reason === "unowned diagnostic") {
		await mkdir(join(workspace, "checks"));
		await writeFile(join(workspace, "checks", "judge.sv"), "module judge; endmodule\n");
	}
	const output = { name: "wrapper", kind: "hdl_source" as const, path: "wrapper.sv" };
	const steps: WorkflowStep[] = [
		{ ...worker, ...(reason === "ambiguous output" ? {outputs:[output]} : {}) },
		{ ...worker, id: "integrate", outputs: [output] },
		{ ...check, onFail: { goTo: "fix", maxRounds: 2, routeByOutput: true } },
	];
	if (reason === "earlier required check") {
		steps.splice(1, 0, { ...check, id:"earlier", command:["earlier"] });
		await writeFile(join(workspace,"goal.json"), JSON.stringify({ ...goal, goalChecks:["earlier","sim"] }));
	}
	const calls: string[] = [];
	let checks = 0;
	const run = create(steps, async step => {
		calls.push(step.id);
		return {ok:true,text:"saved"};
	}, async program => {
		const fail = program === "sim" && ++checks === 1;
		const filename = reason === "unowned diagnostic" ? "checks/judge.sv" : "wrapper.sv";
		return {code:fail ? 1 : 0,stderr:fail ? `${filename}:1: error: bad wiring` : "",stdout:"",notFound:false,timedOut:false};
	});
	const result = await finish(run);
	expect(result.status, result.log.join("\n")).toBe("done");
	expect(calls).toEqual(["fix", "integrate", "fix", "integrate"]);
});

it("uses the saved diagnostic to resume at the output owner after the retry budget is exhausted", async () => {
	await writeFile(join(workspace, "wrapper.sv"), "invalid declaration\n");
	const board: WorkflowStep = {
		...worker, id: "integrate", name: "Integrate",
		outputs: [{ name: "wrapper", kind: "hdl_source", path: "wrapper.sv" }],
	};
	const steps = [worker, board, { ...check, onFail: { goTo: "fix", maxRounds: 1, routeByOutput: true } }];
	const saved = await finish(create(steps, async () => ({ ok: true, text: "saved" }), async () => ({
		code: 1, stderr: "wrapper.sv:1: error: invalid declaration", stdout: "", notFound: false, timedOut: false,
	})));
	expect(saved.status).toBe("failed");
	const runAgent = vi.fn(async (_step: AgentStep, _prompt: string) => ({ ok: true, text: "repaired" }));
	const resumed = create(steps, runAgent, undefined, saved);
	resumed.resume();
	await vi.waitFor(() => expect(resumed.state.status).toBe("done"));
	expect(runAgent).toHaveBeenCalledTimes(1);
	expect(runAgent.mock.calls[0]?.[0].id).toBe(board.id);
	expect(runAgent.mock.calls[0]?.[1]).toContain("Reported source: wrapper.sv:1");
});

const owned = (id: string, path: string, extra: Partial<AgentStep> = {}): AgentStep => ({
	...(worker as AgentStep), id, name: id, outputs: [{ name: id, kind: "hdl_source", path }], ...extra,
});
const failing = (limit: number, diagnostic: (n: number) => string): WorkflowDeps["exec"] => {
	let checks = 0;
	return async () => {
		const fail = ++checks <= limit;
		return { code: fail ? 1 : 0, stdout: "", stderr: fail ? diagnostic(checks) : "", timedOut: false, notFound: false };
	};
};

it("treats a worker that saved no change as no progress and retries with a fresh note and the alternate model", async () => {
	await writeFile(join(workspace, "rtl.sv"), "module a; endmodule\n");
	const rtl = owned("fix", "rtl.sv", { retry: { model: "alternate" } });
	const calls: AgentStep[] = [];
	const prompts: string[] = [];
	const run = create([rtl, { ...check, onFail: { goTo: "fix", maxRounds: 2 } }], async (step, prompt) => {
		calls.push(step); prompts.push(prompt);
		return { ok: true, text: "Stopped at the time limit" };
	}, failing(1, () => "rtl.sv:1: error: bad"));
	const result = await finish(run);
	expect(result.status, result.log.join("\n")).toBe("done");
	expect(result.log.join("\n")).toContain("no change saved");
	expect(prompts[0]).not.toContain("saved no change");
	expect(prompts[1]).toContain("saved no change");
	expect(prompts[1]).toContain("rtl.sv:1: error: bad");
	expect(calls[0]?.model).toBeUndefined();
	expect(calls[1]?.model).toBe("alternate");
});

it("keeps the same model when no alternate is configured", async () => {
	await writeFile(join(workspace, "rtl.sv"), "module a; endmodule\n");
	const models: (string | undefined)[] = [];
	const run = create([owned("fix", "rtl.sv", { model: "primary-model" }), { ...check, onFail: { goTo: "fix", maxRounds: 2 } }], async step => {
		models.push(step.model);
		return { ok: true, text: "idle" };
	}, failing(1, () => "rtl.sv:1: error: bad"));
	await finish(run);
	expect(models).toEqual(["primary-model", "primary-model"]);
});

// REL3-A6 d2-1/d2-2: an unreachable or crashed model server spent every rung of the ladder and was reported as
// "attempts exhausted". It is infrastructure: one attempt, recorded as such, then stop.
it("stops at a model-server failure instead of spending the repair ladder", async () => {
	const calls: string[] = [];
	const run = create([worker, check], async (step) => {
		calls.push(step.server ?? "primary");
		return { ok: false, text: "Model server reported an error: Engine protocol predict request failed: fetch failed", stop: "model_server" as const, server: step.server, modelCalls: 1 };
	});
	const result = await finish(run);
	expect(result.status).toBe("failed");
	expect(calls).toEqual(["primary"]);
	expect(result.factory?.attempts.map((a) => a.failureClass)).toEqual(["infrastructure"]);
	const text = result.steps.find((s) => s.stepId === "fix")!.text;
	expect(text).not.toMatch(/attempts exhausted/);
	expect(text).toMatch(/^Model server failed during Fix\b/);
	expect(text).toContain("Engine protocol predict request failed");
});

it("keeps the ladder for a worker failure that only mentions a fetch error", async () => {
	const calls: string[] = [];
	const run = create([worker, check], async (step) => {
		calls.push(step.server ?? "primary");
		return { ok: false, text: "The bench printed: fetch failed", server: step.server };
	});
	await finish(run);
	expect(calls.length).toBe(5);
});

it("moves the next repair to the fallback server if a timed-out worker saved an incomplete edit", async () => {
	await writeFile(join(workspace, "rtl.sv"), "module a; endmodule\n");
	const attempts: AgentStep[] = [];
	const worker = owned("fix", "rtl.sv", { server: "primary", model: "small", retry: { server: "backup" } });
	const run = create([worker, { ...check, onFail: { goTo: "fix", maxRounds: 2 } }], async step => {
		attempts.push(step);
		await writeFile(join(workspace, "rtl.sv"), `module a; wire attempt_${attempts.length}; // attempt ${attempts.length}\nendmodule\n`);
		return attempts.length === 1 ? { ok: false, text: "Time limit", limit: "time" } : { ok: true, text: "Repaired" };
	}, failing(1, () => "rtl.sv:1: error: incomplete edit"));
	const result = await finish(run);
	expect(result.status, result.log.join("\n")).toBe("done");
	expect(result.log.join("\n")).not.toContain("no change saved");
	expect(attempts.map(step => [step.server, step.model])).toEqual([["primary", "small"], ["backup", undefined]]);
});

it("treats an identical diagnostic from the previous round as no progress even when the worker saved changes", async () => {
	await writeFile(join(workspace, "rtl.sv"), "module a; endmodule\n");
	const prompts: string[] = [];
	let edits = 0;
	const run = create([owned("fix", "rtl.sv"), { ...check, onFail: { goTo: "fix", maxRounds: 3 } }], async (_step, prompt) => {
		prompts.push(prompt);
		const n = ++edits;
		await writeFile(join(workspace, "rtl.sv"), `module a; wire edit_${n}; // edit ${n}\nendmodule\n`);
		return { ok: true, text: "edited" };
	}, failing(2, () => "rtl.sv:1: error: same"));
	const result = await finish(run);
	expect(result.status, result.log.join("\n")).toBe("done");
	expect(result.log.join("\n")).not.toContain("no change saved");
	expect(result.log.join("\n")).toContain("same failure repeated");
	expect(prompts.map(prompt => prompt.includes("same failure repeated"))).toEqual([false, false, true]);
	expect(prompts[2]).toContain("rtl.sv:1: error: same");
});

it("rejects a comment-only re-edit of a failed revision without rerunning its checks", async () => {
	await writeFile(join(workspace, "rtl.sv"), "module a; wire w; endmodule\n");
	let edits = 0;
	let checks = 0;
	const run = create([owned("fix", "rtl.sv"), { ...check, onFail: { goTo: "fix", maxRounds: 3 } }], async () => {
		const n = ++edits;
		await writeFile(join(workspace, "rtl.sv"), `module a; wire w; // attempt ${n}\nendmodule\n`);
		return { ok: true, text: "edited" };
	}, async () => ({ code: ++checks === 1 ? 1 : 0, stdout: "", stderr: checks === 1 ? "rtl.sv:1: error: bad" : "", timedOut: false, notFound: false }));
	const result = await finish(run);
	expect(result.status).toBe("failed");
	expect(checks).toBe(1);
	expect(result.log.join("\n")).toContain("saved a revision an earlier round failed with");
});

// UI check 2026-12-21: a broken acceptance bench went back to the RTL worker three times; it could not edit the bench.
it.each([
	["a bench fault goes to the bench writer only", "FAIL: BENCH INVALID: compilation failed for acceptance_tb\ntb.sv:3: syntax error", ["fix", "bench", "bench"]],
	["a design mismatch still goes to the RTL worker", "FAIL: in_ready depth check: accepted words expected 32 observed 16", ["fix", "bench", "fix", "bench"]],
])("routes %s", async (_name, diagnostic, expected) => {
	await writeFile(join(workspace, "rtl.sv"), "module a; endmodule\n");
	await writeFile(join(workspace, "tb.sv"), "module tb; endmodule\n");
	const calls: string[] = [];
	let n = 0;
	const sim: WorkflowStep = { ...check, onFail: { goTo: "fix", maxRounds: 3, routes: [{ output: "FAIL: BENCH INVALID: ", goTo: "bench" }] } };
	const run = create([owned("fix", "rtl.sv"), owned("bench", "tb.sv"), sim], async step => {
		calls.push(step.id);
		const file = step.id === "fix" ? "rtl.sv" : "tb.sv";
		await writeFile(join(workspace, file), `module ${step.id}; wire w${++n}; endmodule\n`);
		return { ok: true, text: "saved" };
	}, failing(1, () => diagnostic));
	const result = await finish(run);
	expect(result.status, result.log.join("\n")).toBe("done");
	expect(calls.filter((id) => id !== "review")).toEqual(expected);
});

it("rejects a failure route that does not go back to an earlier step", () => {
	const steps: WorkflowStep[] = [owned("fix", "rtl.sv"), { ...check, onFail: { goTo: "fix", maxRounds: 2, routes: [{ output: "X", goTo: "later" }] } }, owned("later", "b.sv")];
	expect(validateWorkflow({ id: "w", name: "W", task: "t", vars: {}, steps })).toContain('Step "sim" can route a failure only back to an earlier step.');
});

it("gives a routed board step one attempt after repeated RTL failures used the round budget", async () => {
	await writeFile(join(workspace, "rtl.sv"), "module a; endmodule\n");
	await writeFile(join(workspace, "wrapper.sv"), "module w; endmodule\n");
	const calls: string[] = [];
	const run = create([owned("fix", "rtl.sv"), owned("integrate", "wrapper.sv"), { ...check, onFail: { goTo: "fix", maxRounds: 2, routeByOutput: true } }], async step => {
		calls.push(step.id);
		return { ok: true, text: "saved" };
	}, failing(2, n => n === 1 ? "rtl.sv:1: error: bad rtl" : "wrapper.sv:1: error: bad wiring"));
	const result = await finish(run);
	expect(result.status, result.log.join("\n")).toBe("done");
	// The RTL repair does not regenerate the finished wrapper; the wrapper still gets its own routed attempt.
	expect(calls).toEqual(["fix", "integrate", "fix", "integrate"]);
});

// Each edit changes code, not only a comment: a comment-only edit is the same revision to the dedup fingerprint (REL3-A6 K7).
const edit = (file = "rtl.sv") => { let n = 0; return () => { n++; return writeFile(join(workspace, file), `module a; wire edit_${n}; // edit ${n}\nendmodule\n`); }; };

it("gives a routed owner a fresh attempt ladder each round instead of exhausting the whole-run cap", async () => {
	await writeFile(join(workspace, "project.json"), JSON.stringify({factory:{servers:["alias","backup"], maxAttempts:2}}));
	await writeFile(join(workspace, "rtl.sv"), "module a; endmodule\n");
	const touch = edit();
	const calls: string[] = [];
	const run = create([owned("fix", "rtl.sv", { takeover: "default" }), { ...check, onFail: { goTo: "fix", maxRounds: 5 } }], async step => {
		calls.push(step.id); await touch();
		return { ok: true, text: "edited" };
	}, failing(4, n => `rtl.sv:1: error: bad ${n}`));
	const result = await finish(run);
	expect(result.status, result.log.join("\n")).toBe("done");
	expect(result.log.join("\n")).not.toContain("attempts exhausted");
	expect(calls).toHaveLength(5);
});

it("detects a repeated diagnostic without a source path despite timestamps and round numbers", async () => {
	await writeFile(join(workspace, "rtl.sv"), "module a; endmodule\n");
	const prompts: string[] = [];
	const touch = edit();
	const run = create([owned("fix", "rtl.sv"), { ...check, onFail: { goTo: "fix", maxRounds: 3 } }], async (_s, prompt) => {
		prompts.push(prompt); await touch();
		return { ok: true, text: "edited" };
	}, failing(2, n => `Error: output mismatch @ ${n * 10} ns at 10:0${n}:00 in round ${n}`));
	await finish(run);
	expect(prompts.map(p => p.includes("same failure repeated"))).toEqual([false, false, true]);
});

it("detects a repeated file:line diagnostic reported through different absolute paths", async () => {
	await writeFile(join(workspace, "rtl.sv"), "module a; endmodule\n");
	const prompts: string[] = [];
	const touch = edit();
	const run = create([owned("fix", "rtl.sv"), { ...check, onFail: { goTo: "fix", maxRounds: 3 } }], async (_s, prompt) => {
		prompts.push(prompt); await touch();
		return { ok: true, text: "edited" };
	}, failing(2, n => `/tmp/run${n}/src/rtl.sv:38: error: syntax error`));
	await finish(run);
	expect(prompts.map(p => p.includes("same failure repeated"))).toEqual([false, false, true]);
});

it("keeps the primary model while the retried step makes progress and swaps only after a stall", async () => {
	await writeFile(join(workspace, "rtl.sv"), "module a; endmodule\n");
	const touch = edit();
	const models: (string | undefined)[] = [];
	const prompts: string[] = [];
	const run = create([owned("fix", "rtl.sv", { model: "primary", retry: { model: "alternate" } }), { ...check, onFail: { goTo: "fix", maxRounds: 4 } }], async (step, prompt) => {
		models.push(step.model); prompts.push(prompt); await touch();
		return { ok: true, text: "edited" };
	}, failing(3, n => n === 1 ? "rtl.sv:1: error: first" : "rtl.sv:1: error: second"));
	const result = await finish(run);
	expect(result.status, result.log.join("\n")).toBe("done");
	// Failure 1 -> new diagnostic (progress), failure 2 and 3 repeat -> stalled retries use the alternate.
	expect(models).toEqual(["primary", "primary", "primary", "alternate"]);
	expect(prompts[1]).not.toContain("same failure repeated");
	expect(prompts[3]).toContain("same failure repeated");
});

it("leaves a worker that passes on the first try untouched", async () => {
	await writeFile(join(workspace, "rtl.sv"), "module a; endmodule\n");
	const touch = edit();
	const seen: AgentStep[] = [];
	const prompts: string[] = [];
	const result = await finish(create([owned("fix", "rtl.sv", { model: "primary", retry: { model: "alternate" } }), { ...check, onFail: { goTo: "fix", maxRounds: 2 } }], async (step, prompt) => {
		seen.push(step); prompts.push(prompt); await touch();
		return { ok: true, text: "edited" };
	}));
	expect(result.status).toBe("done");
	expect(seen.map(step => step.model)).toEqual(["primary"]);
	expect(prompts[0]).not.toContain("saved no change");
	expect(prompts[0]).not.toContain("same failure repeated");
});

it("switches from the routed owner to the configured fallback once the owner's fix leaves the diagnostic unchanged", async () => {
	await writeFile(join(workspace, "rtl.sv"), "module a; endmodule\n");
	await writeFile(join(workspace, "wrapper.sv"), "module w; endmodule\n");
	const calls: string[] = [];
	const run = create([owned("fix", "rtl.sv"), owned("integrate", "wrapper.sv"), { ...check, onFail: { goTo: "fix", maxRounds: 5, routeByOutput: true } }], async step => {
		calls.push(step.id);
		return { ok: true, text: "saved" };
	}, failing(2, () => "wrapper.sv:1: error: cross-file cause"));
	const result = await finish(run);
	expect(result.status, result.log.join("\n")).toBe("done");
	expect(calls).toEqual(["fix", "integrate", "integrate", "fix", "integrate"]);
	expect(result.log.filter(line => line.includes("same diagnostic"))).toHaveLength(1);
});

it("scopes the routed diagnostic and retry task to the selected repair agent", async () => {
	await writeFile(join(workspace, "rtl.sv"), "module a; endmodule\n");
	await writeFile(join(workspace, "wrapper.sv"), "module w; endmodule\n");
	const seen: {id: string; prompt: string}[] = [];
	const steps = [
		owned("fix", "rtl.sv"),
		owned("integrate", "wrapper.sv", { task: "Wire the module", retry: { task: "repair wrapper" } }),
		{ ...check, onFail: { goTo: "fix", maxRounds: 2, routeByOutput: true } },
	];
	const result = await finish(create(steps, async (step, prompt) => {
		seen.push({ id: step.id, prompt });
		return { ok: true, text: "done" };
	}, failing(1, () => "rtl.sv:1: error: bad core interface")));
	expect(result.status).toBe("done");
	expect(seen.map(entry => entry.id)).toEqual(["fix", "integrate", "fix"]);
	expect(seen[2]?.prompt).toContain("bad core interface");
	expect(seen.map(entry => entry.prompt).join("|")).not.toContain("repair wrapper");
});

it("merges workflow facts over project.json facts, with the workflow entry winning on id", async () => {
	await writeFile(join(workspace, "a.tcl"), "-part project-part\n-clock 100\n");
	await writeFile(join(workspace, "b.tcl"), "-part workflow-part\n");
	await writeFile(join(workspace, "project.json"), JSON.stringify({ facts:[{id:"part",source:"a.tcl",pattern:"-part ([a-z-]+)"},{id:"clock",source:"a.tcl",pattern:"-clock ([0-9]+)"}] }));
	const workflow:Workflow={id:"factory",name:"Factory",task:"test",vars:{},factory:{version:1,mode:"yolo",goal:"goal.json",facts:[{id:"part",source:"b.tcl",pattern:"-part ([a-z-]+)"},{id:"extra",source:"nope.tcl",pattern:"(x)"}]},steps:[worker,check]};
	const state=await initializeFactory(workspace,workflow);
	expect(state.facts).toEqual([{id:"clock",value:"100",source:"a.tcl"},{id:"part",value:"workflow-part",source:"b.tcl"}]);
	expect(state.missingFacts).toEqual(["extra"]);
});

it("validates the factory panel fields with clear errors", () => {
	const base:Workflow={id:"factory",name:"Factory",task:"t",vars:{},factory:{version:1,goal:"goal.json"},steps:[worker,check]};
	expect(validateWorkflow({...base,factory:{version:1,goal:"goal.json",errorHints:false,think:false,timeScale:0.25,facts:[{id:"p",source:"a.tcl",pattern:"(x)"}]}})).toEqual([]);
	const problems=(factory:object, steps=base.steps)=>validateWorkflow({...base,factory:{...base.factory!,...factory} as Workflow["factory"],steps}).join(" | ");
	expect(problems({timeScale:0.1})).toMatch(/time scale/i);
	expect(problems({errorHints:"no"})).toMatch(/errorHints must be true or false/);
	expect(problems({think:1})).toMatch(/think must be true or false/);
	expect(problems({facts:[{id:"p",source:"a",pattern:"("}]})).toMatch(/invalid pattern/);
	expect(problems({facts:[{id:"p",source:"a",pattern:"(x)"},{id:"p",source:"b",pattern:"(y)"}]})).toMatch(/duplicated/);
	expect(problems({facts:[{id:"",source:"a",pattern:"(x)"}]})).toMatch(/needs an id/);
	expect(problems({},[{...worker,cheapFirst:"yes"} as unknown as WorkflowStep,check])).toMatch(/cheapFirst/);
	expect(problems({},[worker,{...check,vcd:" "} as WorkflowStep])).toMatch(/waveform/);
});
