import { spawnSync } from "node:child_process";
import { cp, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { expect, it, vi } from "vitest";
import { withIcarusOnPath } from "../desktop/icarus-path.mjs";
import { makeLibraryContext } from "../src/error-library/index.ts";
import { prepareFactoryCandidate } from "../src/factory/candidate.ts";
import type { Workflow } from "../src/shared/api.ts";
import { realExec } from "../src/tools/exec.ts";
import { createWorkflowRun } from "../src/workflow.ts";

const source = resolve("examples/factory/stream-counter");
const env = withIcarusOnPath();
const hasSimulator = spawnSync("iverilog", ["-V"], { env }).status === 0;

const stimulus = JSON.stringify([[1, 0, 0, 1], [0, 1, 1, 17], [0, 1, 0, 2], [0, 0, 1, 1], [1, 1, 1, 1]]);

it.skipIf(!hasSimulator)("simulates the factory example, rejects a faulty candidate, then verifies the repaired revision", async () => {
	const runsDir = await mkdtemp(join(tmpdir(), "factory-example-"));
	const workflow: Workflow = JSON.parse(await readFile("workflows/fpga-factory.json", "utf8"));
	const initial = await readFile(join(source, workflow.vars.rtl!), "utf8");
	const pathKey = Object.keys(env).find(key => key.toLowerCase() === "path")!;
	vi.stubEnv(pathKey, env[pathKey]);
	try {
		const candidate = (await prepareFactoryCandidate(source, runsDir, "example", workflow))!;
		let attempts = 0;
		const run = createWorkflowRun("example", workflow, await readFile(join(source, "TASK.md"), "utf8"), {
			...candidate, exec: realExec, knownServers: ["a", "b"], defaultServer: "a",
			runAgent: async (step, prompt) => {
				const [output] = candidate.workerOutputs(step);
				let content: string | undefined;
				switch (step.id) {
					case "surveyor": content = JSON.stringify({ top: "stream_counter", clocks: ["clk"] }); break;
					case "plan": content = "Count handshakes and preserve reset and wraparound."; break;
					case "implement":
						content = ++attempts === 1 ? initial : initial.replace("if (valid)", "if (valid && ready)");
						break;
					case "testbench":
						expect(prompt).toContain("input wire clk, rst, valid, ready");
						expect(prompt).toContain("output reg [3:0] count");
						expect(prompt).not.toContain("else if (valid");
						expect(prompt).toContain("[reset, valid, ready, repetitions]");
						content = stimulus;
						break;
					case "review":
						expect(prompt).toContain("regression: PASS");
						expect(prompt).toContain("acceptance: PASS");
						expect(prompt).toContain("worker_sim: PASS");
						break;
				}
				if (content !== undefined) {
					const file = join(candidate.workspace, output!);
					await mkdir(dirname(file), { recursive: true });
					await writeFile(file, content);
				}
				return { ok: true, text: "Scripted stage completed", server: step.server, model: "scripted" };
			},
		});
		const finished = new Promise<void>(resolveDone => run.subscribe(event => {
			if (event.type !== "state") return;
			if (event.state.status === "paused") queueMicrotask(() => run.resume());
			if (["done", "failed", "stopped"].includes(event.state.status)) resolveDone();
		}));
		run.start();
		await finished;
		expect(run.state.status, run.state.log.join("\n")).toBe("done");
		expect(run.state.factory?.checks.filter(c => c.stepId === "acceptance").map(c => c.passed)).toEqual([false, true]);
		expect(run.events.some(event => event.type === "state" && event.state.steps.some(step =>
			step.stepId === "acceptance" && step.status === "failed" && /^FATAL:/m.test(step.text)))).toBe(true);
		expect(run.state.verifiedCandidate?.checkStepIds).toEqual(["regression", "acceptance", "worker_sim"]);
		expect(await readFile(join(run.state.factory!.promotedWorkspace!, workflow.vars.testbench!), "utf8")).toBe(stimulus);
		expect(await readFile(join(source, workflow.vars.rtl!), "utf8")).toBe(initial);
	} finally {
		vi.unstubAllEnvs();
		await rm(runsDir, { recursive: true, force: true });
	}
}, 60000);

const dev = resolve("examples/factory/kcu116-press-counter-dev");
const lateCounter = (extra: number) => `module press_counter #(parameter integer STABLE_CYCLES = 300000) (input wire clk, input wire rst, input wire pressed, output reg [3:0] count);
    reg accepted;
    integer stable;
    always @(posedge clk) begin
        if (rst) begin accepted <= 0; stable <= 0; count <= 0; end
        else if (pressed == accepted) stable <= 0;
        else if (stable + 1 >= STABLE_CYCLES + ${extra}) begin
            accepted <= pressed; stable <= 0;
            if (pressed && count != 15) count <= count + 1;
        end else stable <= stable + 1;
    end
endmodule
`;

/** Runs the dev counter's core simulation on the given RTL and returns the model-visible step. */
async function runDevCore(rtl: string, hints: boolean) {
	const dir = await mkdtemp(join(tmpdir(), "press-dev-"));
	const library = await mkdtemp(join(tmpdir(), "press-lib-"));
	const pathKey = Object.keys(env).find(key => key.toLowerCase() === "path")!;
	vi.stubEnv(pathKey, env[pathKey]);
	try {
		await cp(dev, dir, { recursive: true });
		await writeFile(join(dir, "rtl/press_counter.sv"), rtl);
		const workflow: Workflow = { id: "w", name: "W", task: "", vars: {}, steps: [{ id: "core", type: "command", name: "Core", projectCommand: "simulate_core", timeoutSec: 35, vcd: "runs/simulation/core.vcd" }] };
		const run = createWorkflowRun("press", workflow, "", { workspace: dir, exec: realExec, errorLibrary: makeLibraryContext({ hints, dir: library }), runAgent: async () => ({ ok: true, text: "" }) });
		await new Promise<void>(done => run.subscribe(event => { if (event.type === "state" && ["done", "failed", "stopped"].includes(event.state.status)) done(); }) && run.start());
		return run.state.steps.find(step => step.stepId === "core")!;
	} finally {
		vi.unstubAllEnvs();
		await rm(dir, { recursive: true, force: true });
		await rm(library, { recursive: true, force: true });
	}
}

it.skipIf(!hasSimulator)("counter case: the first wrong edge shows threshold, previous stability count, sampled input and accepted level, and sparse rows get no cycle claim", async () => {
	const step = await runDevCore(lateCounter(1), true);
	expect(step.status).toBe("failed");
	const first = step.text.split("\n")[0]!;
	expect(first).toContain("count expected 1, got 0");
	expect(first).toContain("sampled=1");
	expect(first).toContain("stable 3 samples now and 2 on the edge before");
	expect(first).toContain("threshold=3");
	expect(first).toContain("accepted level should be 1");
	expect(step.failureEvidence?.kind).toBe("behavior");
	// The mismatch rows are several edges apart, so no distance in cycles may be stated.
	expect(step.text).not.toMatch(/late by \d+ clock cycle|early by \d+ clock cycle/);
}, 60000);

it.skipIf(!hasSimulator)("a correct counter gives no failure and no hint; a check-script rejection names the real error, not the throw line", async () => {
	expect((await runDevCore(lateCounter(0), true)).status).toBe("passed");
	const step = await runDevCore("module press_counter #(parameter integer STABLE_CYCLES = 3) (input clk, rst, pressed, output [3:0] count);\n`include \"x.vh\"\nendmodule\n", true);
	expect(step.status).toBe("failed");
	expect(step.failureEvidence?.message).toMatch(/^Error: Fixture HDL must be standalone/);
	expect(step.failureEvidence?.kind).toBe("checker");
	expect(step.text).not.toContain("throw new Error");
	expect(step.text).not.toMatch(/Hint:/);
}, 60000);

it.skipIf(!hasSimulator)("counts the hint funnel: eligible, generated, delivered to a repair worker, then an edit saved", async () => {
	const dir = await mkdtemp(join(tmpdir(), "press-funnel-"));
	const library = await mkdtemp(join(tmpdir(), "press-lib-"));
	const pathKey = Object.keys(env).find(key => key.toLowerCase() === "path")!;
	vi.stubEnv(pathKey, env[pathKey]);
	try {
		await cp(dev, dir, { recursive: true });
		const workflow: Workflow = { id: "w", name: "W", task: "", vars: {}, steps: [
			{ id: "develop", type: "agent", name: "Develop", agent: "factory-rtl", task: "t", outputs: [{ name: "rtl", kind: "hdl_source", path: "rtl/press_counter.sv", required: true }] },
			{ id: "core", type: "command", name: "Core", projectCommand: "simulate_core", timeoutSec: 35, vcd: "runs/simulation/core.vcd", onFail: { goTo: "develop", maxRounds: 2 } },
		] };
		const prompts: string[] = [];
		let calls = 0;
		const run = createWorkflowRun("funnel", workflow, "", {
			workspace: dir, exec: realExec, errorLibrary: makeLibraryContext({ hints: true, dir: library }),
			runAgent: async (_step, prompt) => {
				prompts.push(prompt);
				// First worker leaves the stub (count is always 0), the second saves a different, still wrong design.
				if (++calls === 2) await writeFile(join(dir, "rtl/press_counter.sv"), lateCounter(1));
				return { ok: true, text: "done", modelCalls: 1 };
			},
		});
		await new Promise<void>(done => { run.subscribe(event => { if (event.type === "state" && ["done", "failed", "stopped"].includes(event.state.status)) done(); }); run.start(); });
		const funnel = run.state.hintFunnel!;
		expect(funnel.eligible).toBeGreaterThanOrEqual(2);
		expect(funnel.generated).toBeGreaterThanOrEqual(1);
		expect(funnel.delivered).toBeGreaterThanOrEqual(1);
		expect(funnel.delivered).toBeLessThanOrEqual(funnel.generated);
		expect(funnel.relevantEdit).toBe(1);
		expect(prompts[1]).toContain("Hint:");
		expect(prompts[1]).toContain("every result is 0");
	} finally {
		vi.unstubAllEnvs();
		await rm(dir, { recursive: true, force: true });
		await rm(library, { recursive: true, force: true });
	}
}, 60000);

it("leaves the funnel out when hints are off", async () => {
	const workflow: Workflow = { id: "w", name: "W", task: "", vars: {}, steps: [{ id: "c", type: "command", name: "C", command: ["x"] }] };
	const run = createWorkflowRun("off", workflow, "", { workspace: tmpdir(), exec: async () => ({ code: 0, stdout: "", stderr: "", timedOut: false, notFound: false }), runAgent: async () => ({ ok: true, text: "" }) });
	await new Promise<void>(done => { run.subscribe(event => { if (event.type === "state" && ["done", "failed", "stopped", "passed"].includes(event.state.status)) done(); }); run.start(); });
	expect(run.state.hintFunnel).toBeUndefined();
});
