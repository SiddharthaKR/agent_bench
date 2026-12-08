import { spawnSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { expect, it, vi } from "vitest";
import { withIcarusOnPath } from "../desktop/icarus-path.mjs";
import { prepareFactoryCandidate } from "../src/factory/candidate.ts";
import type { Workflow } from "../src/shared/api.ts";
import { realExec } from "../src/tools/exec.ts";
import { createWorkflowRun } from "../src/workflow.ts";

const source = resolve("examples/factory/stream-counter");
const env = withIcarusOnPath();
const hasSimulator = spawnSync("iverilog", ["-V"], { env }).status === 0;

const bench = `module worker_tb;
    reg clk = 0, rst = 1, valid = 1, ready = 1;
    wire [3:0] count;
    stream_counter dut(clk, rst, valid, ready, count);
    task edge_check(input [3:0] expected);
        begin
            #1 clk = 1; #1;
            if (count !== expected) $fatal(1, "counter mismatch");
            clk = 0;
        end
    endtask
    initial begin
        edge_check(0);
        rst = 0; edge_check(1);
        ready = 0; edge_check(1);
        $display("FACTORY_WORKER_PASS"); $finish;
    end
endmodule
`;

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
						content = bench;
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
		expect(await readFile(join(source, workflow.vars.rtl!), "utf8")).toBe(initial);
	} finally {
		vi.unstubAllEnvs();
		await rm(runsDir, { recursive: true, force: true });
	}
}, 60000);
