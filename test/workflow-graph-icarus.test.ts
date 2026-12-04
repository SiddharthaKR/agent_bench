import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import type { Workflow, WorkflowRunState } from "../src/shared/api.ts";
import { realExec } from "../src/tools/exec.ts";
import { createWorkflowRun } from "../src/workflow.ts";
import { runAgent } from "../src/agent.ts";
import { applyGraphEvidence, graphEvidenceFromSaved, saveStepAttempts, type GraphEvidence } from "../src/shared/workflow-attempts.ts";
import { connectWorkflowSteps } from "../web/src/workflows/graph-connections.ts";

const icarusAvailable = spawnSync("iverilog", ["-V"], { windowsHide: true }).status === 0
	&& spawnSync("vvp", ["-V"], { windowsHide: true }).status === 0;

it.skipIf(!icarusAvailable)("records a real simulation failure, briefs the repair agent, and keeps the diff and passing rerun", async () => {
	const workspace = await mkdtemp(path.join(tmpdir(), "agentbench-repair-"));
	try {
		const agentDir = path.join(workspace, "agent");
		await mkdir(agentDir);
		await writeFile(path.join(agentDir, "agent.json"), JSON.stringify({ name: "Repair", tools: ["replace_lines"] }));
		await writeFile(path.join(agentDir, "prompt.md"), "Repair RTL.");
		await writeFile(path.join(workspace, "dut.sv"), "module dut(input logic a, output logic y);\nassign y = !a;\nendmodule\n");
		await writeFile(path.join(workspace, "tb.sv"), [
			"module tb;", "logic a, y;", "dut d(a, y);", "initial begin a = 1; #1;",
			`if (y !== 1'b1) $fatal(1, "expected 1, got %b", y);`,
			'$display("PASS repair simulation"); $finish; end', "endmodule", "",
		].join("\n"));
		const workflow: Workflow = {
			id: "repair", name: "Repair", task: "", vars: {}, steps: [
				{ id: "repair", type: "agent", name: "Repair", task: "Fix the design.", agent: "fpga", afterFailure: true },
				{ id: "compile", type: "command", name: "Compile", command: ["iverilog", "-g2012", "-s", "tb", "-o", ".build/sim.out", "dut.sv", "tb.sv"] },
				{ id: "simulate", type: "command", name: "Simulate", command: ["vvp", ".build/sim.out"], onFail: { goTo: "repair", maxRounds: 2 } },
			],
		};
		let brief = "";
		let calls = 0;
		const run = createWorkflowRun("repair", workflow, "", {
			workspace, exec: realExec,
			runAgent: async (_step, task, signal, _onLine, _onQuestion, _budget, captureEdits) => {
				brief = task;
				const result = await runAgent({
					agentDir, workspace, runsDir: path.join(workspace, "runs"), task, signal, captureEdits,
					server: { baseUrl: "http://fake/v1", model: "scripted" },
					commands: { compile: [], simulate: [] },
					fetchFn: async () => new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content: ++calls === 1
						? "@tool replace_lines\npath: dut.sv\nfrom: 2\nto: 2\n---\nassign y = a;\n@end" : "Corrected the output." }, finish_reason: "stop" }] })),
				});
				return { ok: result.reason === "done", text: result.finalText, repairEdits: result.repairEdits };
			},
		});
		let evidence: GraphEvidence | undefined;
		const done = new Promise<WorkflowRunState>((resolve) => {
			const unsubscribe = run.subscribe((event) => {
				evidence = applyGraphEvidence(evidence, event);
				if (event.type !== "state" || !["done", "failed", "stopped"].includes(event.state.status)) return;
				unsubscribe();
				resolve(event.state);
			});
		});
		run.start();
		const state = await done;
		expect(state.status, JSON.stringify(state)).toBe("done");
		expect(brief).toContain("expected 1, got 0");
		expect(brief).toContain("Reported source: tb.sv:5");
		expect(brief).toContain("5: if (y !==");
		const saved = graphEvidenceFromSaved(state, saveStepAttempts(evidence!));
		expect(saved.get("simulate")?.map(({ result }) => result.status)).toEqual(["failed", "passed"]);
		expect(saved.get("simulate")?.[0]?.result.failureEvidence?.source).toMatchObject({ path: "tb.sv", line: 5 });
		expect(saved.get("repair")?.[0]?.result.repairEdits?.[0]).toMatchObject({ path: "dut.sv", lines: expect.arrayContaining([
			{ kind: "del", line: 2, text: "assign y = !a;" }, { kind: "add", line: 2, text: "assign y = a;" },
		]) });
	} finally {
		await rm(workspace, { recursive: true, force: true });
	}
}, 15_000);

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
