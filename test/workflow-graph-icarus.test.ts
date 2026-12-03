import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import type { Workflow, WorkflowRunState } from "../src/shared/api.ts";
import { realExec } from "../src/tools/exec.ts";
import { createWorkflowRun } from "../src/workflow.ts";
import { connectWorkflowSteps } from "../web/src/workflows/graph-connections.ts";

const icarusAvailable = spawnSync("iverilog", ["-V"], { windowsHide: true }).status === 0
	&& spawnSync("vvp", ["-V"], { windowsHide: true }).status === 0;

it.skipIf(!icarusAvailable)("runs visual parallel lanes before an actual SystemVerilog simulation", async () => {
	const workspace = await mkdtemp(path.join(tmpdir(), "agentbench-graph-"));
	try {
		const workflow: Workflow = {
			id: "graph-icarus", name: "Graph Icarus", task: "Build and check RTL", vars: {},
			steps: [
				{ id: "rtl", type: "agent", name: "RTL", agent: "fpga", server: "a", task: "Write the RTL" },
				{ id: "tb", type: "agent", name: "Testbench", agent: "testbench", server: "b", task: "Write the testbench" },
				{ id: "compile", type: "command", name: "Compile", command: ["iverilog", "-g2012", "-s", "tb", "-o", ".build/sim.out", "dut.sv", "tb.sv"] },
				{ id: "simulate", type: "command", name: "Simulate", command: ["vvp", ".build/sim.out"] },
			],
		};
		const connected = connectWorkflowSteps(workflow, "rtl", "tb", "parallel");
		if (!connected.ok) throw new Error(connected.error);
		const opened = new Set<string>();
		let inputsReady!: () => void;
		const bothStarted = new Promise<void>((resolve) => { inputsReady = resolve; });
		const handle = createWorkflowRun("graph-icarus", connected.workflow, workflow.task, {
			workspace, exec: realExec, knownServers: ["a", "b"],
			runAgent: async (step) => {
				opened.add(step.id);
				if (opened.size === 2) inputsReady();
				await bothStarted;
				if (step.id === "rtl") {
					await writeFile(path.join(workspace, "dut.sv"), "module dut(input logic a, output logic y); assign y = !a; endmodule\n");
				} else {
					await writeFile(path.join(workspace, "tb.sv"), [
						"module tb;",
						"logic a, y;",
						"dut d(a, y);",
						"initial begin a = 0; #1; if (y !== 1'b1) $fatal(1);",
						"a = 1; #1; if (y !== 1'b0) $fatal(1);",
						'$display("PASS graph simulation"); $finish; end',
						"endmodule",
					].join("\n"));
				}
				return { ok: true, text: "Wrote fixture" };
			},
		});
		const done = new Promise<WorkflowRunState>((resolve) => {
			const unsubscribe = handle.subscribe((event) => {
				if (event.type !== "state" || !["done", "failed", "stopped"].includes(event.state.status)) return;
				unsubscribe();
				resolve(event.state);
			});
		});
		handle.start();
		const state = await done;
		expect(state.log, state.steps.map((step) => step.text).join("\n")).toContain("Round 1: all steps passed.");
		expect(state.steps.find((step) => step.stepId === "simulate")).toMatchObject({
			status: "passed", text: expect.stringContaining("PASS graph simulation"),
		});
	} finally {
		await rm(workspace, { recursive: true, force: true });
	}
}, 15_000);
