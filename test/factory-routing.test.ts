import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentStep, Workflow, WorkflowStep } from "../src/shared/api.ts";
import { createWorkflowRun, type WorkflowDeps } from "../src/workflow.ts";

let workspace: string;
beforeEach(async () => {
	workspace = await mkdtemp(join(tmpdir(), "factory-routing-"));
	await writeFile(join(workspace, "goal.json"), JSON.stringify({ requirements: [{ id: "data", text: "Count presses", checks: ["sim"] }] }));
	await writeFile(join(workspace, "project.json"), JSON.stringify({ factory: { servers: ["alias", "backup"] } }));
	const filler = Array.from({ length: 30 }, (_, i) => `// line ${i}`).join("\n");
	await writeFile(join(workspace, "rtl.sv"), `module core(input clk, output reg [3:0] count);\n${filler}\nendmodule\n`);
	await writeFile(join(workspace, "wrapper.sv"), `module top(input clk, output [3:0] led_pin);\n${filler}\nendmodule\n`);
	await writeFile(join(workspace, "tb.sv"), `module tb;\n${filler}\nendmodule\n`);
});
afterEach(() => rm(workspace, { recursive: true, force: true }));

const base: AgentStep = { id: "fix", type: "agent", name: "Fix", agent: "fpga", task: "fix", takeover: "default" };
const owned = (id: string, path: string): AgentStep => ({ ...base, id, name: id, outputs: [{ name: id, kind: "hdl_source", path }] });
const sim = (goTo: string, maxRounds = 6): WorkflowStep => ({ id: "sim", type: "command", name: "Simulate", command: ["sim"], onFail: { goTo, maxRounds, routeByOutput: true } });
function create(steps: WorkflowStep[], runAgent: WorkflowDeps["runAgent"], exec: WorkflowDeps["exec"]) {
	const workflow: Workflow = { id: "factory", name: "Factory", task: "test", vars: {}, factory: { version: 1, mode: "yolo", goal: "goal.json" }, steps };
	return createWorkflowRun("test", workflow, "test", { workspace, factoryCandidate: true, workerOutputs: step => (step.outputs ?? []).flatMap(port => port.path ? [port.path] : []), knownServers: ["primary", "alias", "backup"], defaultServer: "primary", serverEndpoints: { primary: "one", alias: "one/", backup: "two" }, runAgent, exec });
}
async function finish(run: ReturnType<typeof create>) {
	run.start();
	await vi.waitFor(() => expect(["done", "failed"]).toContain(run.state.status), { timeout: 5000 });
	return run.state;
}
/** The check fails with the given messages in order, then passes. */
const failWith = (...messages: string[]): WorkflowDeps["exec"] => {
	let n = 0;
	return async () => {
		const message = messages[n++];
		return { code: message ? 1 : 0, stdout: "", stderr: message ?? "", timedOut: false, notFound: false };
	};
};
let edits = 0;
// Each edit changes code, not only a comment: a comment-only edit is the same revision to the dedup fingerprint (REL3-A6 K7).
const touch = async (file: string) => {
	const n = ++edits;
	const text = await readFile(join(workspace, file), "utf8");
	await writeFile(join(workspace, file), text.replace(/endmodule\n$/, `wire edit_${n}; // edit ${n}\nendmodule\n`));
};
const record = (calls: { step: AgentStep; prompt: string }[], file?: Record<string, string>) => async (step: AgentStep, prompt: string) => {
	calls.push({ step, prompt });
	const path = file?.[step.id];
	if (path) await touch(path);
	return { ok: true, text: "saved" };
};

it("sends a testbench assertion about a core signal to the core owner only and reruns the integrated check", async () => {
	const calls: { step: AgentStep; prompt: string }[] = [];
	const steps = [owned("fix", "rtl.sv"), owned("integrate", "wrapper.sv"), sim("integrate")];
	const result = await finish(create(steps, record(calls), failWith("tb.sv:7: assertion failed: count mismatch, expected 3 got 2")));
	expect(result.status, result.log.join("\n")).toBe("done");
	expect(calls.map(c => c.step.id)).toEqual(["fix", "integrate", "fix"]);
	expect(calls[2]!.prompt).toContain("count mismatch");
	expect(result.factory?.checks.map(c => [c.stepId, c.passed])).toEqual([["sim", false], ["sim", true]]);
	expect(result.verifiedCandidate?.checkStepIds).toEqual(["sim"]);
});

it("sends a testbench assertion about a wrapper pin to the wrapper owner only", async () => {
	const calls: { step: AgentStep; prompt: string }[] = [];
	const steps = [owned("fix", "rtl.sv"), owned("integrate", "wrapper.sv"), sim("fix")];
	const result = await finish(create(steps, record(calls), failWith("tb.sv:7: assertion failed: led_pin mismatch")));
	expect(result.status, result.log.join("\n")).toBe("done");
	expect(calls.map(c => c.step.id)).toEqual(["fix", "integrate", "integrate"]);
});

it("falls back to the configured repair step without widening any step's permissions when ownership is ambiguous", async () => {
	const calls: { step: AgentStep; prompt: string }[] = [];
	const steps = [owned("fix", "rtl.sv"), owned("integrate", "wrapper.sv"), sim("fix")];
	const result = await finish(create(steps, record(calls), failWith("tb.sv:7: assertion failed: clk edge missed")));
	expect(result.status, result.log.join("\n")).toBe("done");
	expect(calls.map(c => c.step.id)).toEqual(["fix", "integrate", "fix", "integrate"]);
	for (const call of calls) {
		const declared = steps.find(step => step.id === call.step.id) as AgentStep;
		expect(call.step.outputs).toEqual(declared.outputs);
		expect(call.step.tools).toEqual(declared.tools);
	}
});

it("treats a repeated diagnosis as the same when only the line numbers change", async () => {
	const calls: { step: AgentStep; prompt: string }[] = [];
	const steps = [owned("fix", "rtl.sv"), sim("fix")];
	const result = await finish(create(steps, record(calls, { fix: "rtl.sv" }), failWith("rtl.sv:5: error: count width mismatch", "rtl.sv:9: error: count width mismatch")));
	expect(result.status, result.log.join("\n")).toBe("done");
	expect(calls.map(c => c.prompt.includes("same failure repeated"))).toEqual([false, false, true]);
});

it("detects behavior, syntax, behavior as a stall and switches the owner to the fallback", async () => {
	const calls: { step: AgentStep; prompt: string }[] = [];
	const steps = [owned("fix", "rtl.sv"), owned("integrate", "wrapper.sv"), sim("fix")];
	const behavior = "tb.sv:7: assertion failed: count mismatch";
	const result = await finish(create(steps, record(calls, { fix: "rtl.sv", integrate: "wrapper.sv" }), failWith(behavior, "rtl.sv:2: error: syntax error near ;", behavior)));
	expect(result.status, result.log.join("\n")).toBe("done");
	expect(result.log.filter(line => line.includes("same failure repeated"))).toHaveLength(1);
	expect(result.log.join("\n")).toContain("same diagnostic");
});

it("stops with the evidence when the same diagnosis keeps coming back", async () => {
	const calls: { step: AgentStep; prompt: string }[] = [];
	const steps = [owned("fix", "rtl.sv"), sim("fix", 20)];
	const same = "rtl.sv:3: error: stuck";
	const result = await finish(create(steps, record(calls, { fix: "rtl.sv" }), failWith(...Array(9).fill(same))));
	expect(result.status).toBe("failed");
	expect(calls.length).toBeLessThanOrEqual(4);
	expect(result.log.join("\n")).toMatch(/no progress|same diagnosis/i);
});

it("gives the routed owner its previous edit as a diff", async () => {
	const calls: { step: AgentStep; prompt: string }[] = [];
	const steps = [owned("fix", "rtl.sv"), sim("fix")];
	const result = await finish(create(steps, record(calls, { fix: "rtl.sv" }), failWith("rtl.sv:1: error: bad")));
	expect(result.status, result.log.join("\n")).toBe("done");
	expect(calls[1]!.prompt).toContain("Your previous edit to rtl.sv");
	expect(calls[1]!.prompt).toMatch(/\+.*edit \d+/);
	expect(calls[0]!.prompt).not.toContain("Your previous edit");
});

it("does not call a failure stalled while the later mismatches change, even if the first line is the same", async () => {
	const calls: { step: AgentStep; prompt: string }[] = [];
	const steps = [owned("fix", "rtl.sv"), sim("fix", 20)];
	const rounds = [1, 2, 3, 4, 5].map(n => `tb.sv:7: assertion failed: count expected 1, got 0\ntb.sv:7: assertion failed: count expected 2, got ${n}`);
	const result = await finish(create(steps, record(calls, { fix: "rtl.sv" }), failWith(...rounds)));
	expect(result.status, result.log.join("\n")).toBe("done");
	expect(result.log.join("\n")).not.toMatch(/no progress/);
});

it("still stops when the whole failure output is identical three times", async () => {
	const calls: { step: AgentStep; prompt: string }[] = [];
	const steps = [owned("fix", "rtl.sv"), sim("fix", 20)];
	const same = "tb.sv:7: assertion failed: count expected 1, got 0\ntb.sv:7: assertion failed: count expected 2, got 1";
	const result = await finish(create(steps, record(calls, { fix: "rtl.sv" }), failWith(...Array(9).fill(same))));
	expect(result.status).toBe("failed");
	expect(calls.length).toBe(3);
	expect(result.log.join("\n")).toMatch(/no progress/);
});
