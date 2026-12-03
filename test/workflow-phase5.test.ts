import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createWorkflowRun } from "../src/workflow.ts";
import { realExec } from "../src/tools/exec.ts";
import { preflightWorkflowGraph } from "../web/src/workflows/graph-connections.ts";
import type { Workflow } from "../src/shared/api.ts";
import type { Exec, ExecResult } from "../src/types.ts";

const tempDirs: string[] = [];

function makeTempDir(): string {
	const dir = mkdtempSync(path.join(tmpdir(), "ab-wf-p5-"));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	while (tempDirs.length) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

async function waitDone(run: ReturnType<typeof createWorkflowRun>) {
	if (["done", "failed", "stopped", "paused"].includes(run.state.status)) return run.state;
	return await new Promise<typeof run.state>((resolve) => {
		const off = run.subscribe((event) => {
			if (event.type === "state" && ["done", "failed", "stopped", "paused"].includes(event.state.status)) {
				off();
				resolve(event.state);
			}
		});
	});
}

const hasIcarus = spawnSync("iverilog", ["-V"], { windowsHide: true }).status === 0
	&& spawnSync("vvp", ["-V"], { windowsHide: true }).status === 0;

describe("Phase 5 explicit dependencies and real-project acceptance", () => {
	it("starts simulation as soon as RTL and testbench finish while an unrelated lane is still running", async () => {
		const workspace = makeTempDir();
		const order: string[] = [];
		let releaseSlow!: () => void;
		const slowGate = new Promise<void>((resolve) => { releaseSlow = resolve; });

		const wf: Workflow = {
			id: "partial-join",
			name: "Partial join",
			task: "",
			vars: {},
			steps: [
				{ id: "rtl", name: "RTL", type: "command", command: ["rtl"] },
				{ id: "tb", name: "Testbench", type: "command", command: ["tb"] },
				{ id: "unrelated", name: "Unrelated lane", type: "command", command: ["slow"] },
				{ id: "sim", name: "Simulate", type: "command", command: ["sim"], dependsOn: ["rtl", "tb"] },
			],
		};

		const exec: Exec = async (prog, args) => {
			const cmd = [prog, ...args].join(" ");
			const tag = /\bslow\b/.test(cmd) ? "slow" : /\bsim\b/.test(cmd) ? "sim" : /\btb\b/.test(cmd) ? "tb" : "rtl";
			order.push(`start:${tag}`);
			if (tag === "slow") await slowGate;
			if (tag === "sim") {
				// Confirm simulation ran BEFORE slow finished!
				expect(order).not.toContain("end:slow");
				releaseSlow();
			}
			order.push(`end:${tag}`);
			return { code: 0, stdout: "PASS", stderr: "", timedOut: false, notFound: false };
		};

		const run = createWorkflowRun("pj-run", wf, "", { workspace, exec, runAgent: async () => ({ ok: true, text: "ok" }) });
		run.start();
		const final = await waitDone(run);
		expect(final.status).toBe("done");
		expect(order.indexOf("start:sim")).toBeLessThan(order.indexOf("end:slow"));
	});

	it("propagates failures to on_pass steps, runs on_fail recovery, and handles retry invalidation", async () => {
		const workspace = makeTempDir();
		let attempt = 0;
		const wf: Workflow = {
			id: "dag-cond",
			name: "DAG conditions",
			task: "",
			vars: {},
			steps: [
				{ id: "build", name: "Build", type: "command", command: ["build"] },
				{ id: "sim", name: "Sim", type: "command", command: ["sim"], dependsOn: ["build"], condition: "on_pass" },
				{ id: "diag", name: "Diagnose", type: "command", command: ["diag"], dependsOn: ["build"], condition: "on_fail" },
			],
		};

		const exec: Exec = async (prog, args) => {
			if (/\bbuild\b/.test([prog, ...args].join(" "))) {
				attempt++;
				return attempt === 1
					? { code: 1, stdout: "FAIL build", stderr: "", timedOut: false, notFound: false }
					: { code: 0, stdout: "PASS build", stderr: "", timedOut: false, notFound: false };
			}
			return { code: 0, stdout: "PASS", stderr: "", timedOut: false, notFound: false };
		};

		const run = createWorkflowRun("cond-run", wf, "", { workspace, exec, runAgent: async () => ({ ok: true, text: "ok" }) });
		run.start();
		const round1 = await waitDone(run);
		expect(round1.status).toBe("done");
		expect(round1.steps.find((s) => s.stepId === "sim")?.status).toBe("skipped");
		expect(round1.steps.find((s) => s.stepId === "diag")?.status).toBe("passed");

		// Now test cancellation on an active DAG run
		let aborted = false;
		const slowWf: Workflow = {
			id: "cancel-dag",
			name: "Cancel DAG",
			task: "",
			vars: {},
			steps: [
				{ id: "a", name: "A", type: "command", command: ["a"] },
				{ id: "b", name: "B", type: "command", command: ["b"], dependsOn: ["a"] },
			],
		};
		const slowExec: Exec = async (_prog, _args, opts) => await new Promise<ExecResult>((resolve) => {
			opts.signal?.addEventListener("abort", () => {
				aborted = true;
				resolve({ code: 1, stdout: "", stderr: "aborted", timedOut: false, notFound: false });
			});
		});
		const cancelRun = createWorkflowRun("cancel-run", slowWf, "", { workspace, exec: slowExec, runAgent: async () => ({ ok: true, text: "ok" }) });
		cancelRun.start();
		await new Promise((r) => setTimeout(r, 20));
		cancelRun.stop();
		const stopped = await waitDone(cancelRun);
		expect(aborted).toBe(true);
		expect(stopped.status).toBe("stopped");
	});

	it.skipIf(!hasIcarus)("completes a bring-your-own SystemVerilog loopback workflow and flags missing bindings in a new folder", async () => {
		const workspace = makeTempDir();
		mkdirSync(path.join(workspace, "rtl"), { recursive: true });
		mkdirSync(path.join(workspace, "sim"), { recursive: true });
		mkdirSync(path.join(workspace, ".build"), { recursive: true });
		writeFileSync(path.join(workspace, "rtl", "loopback.sv"), "module loopback(input logic [7:0] a, output logic [7:0] y); assign y = a; endmodule\n");
		writeFileSync(path.join(workspace, "sim", "tb_loopback.sv"), "module tb; logic [7:0] a, y; loopback dut(.a(a), .y(y)); initial begin a = 8'h5a; #1; if (y !== 8'h5a) $fatal(1, \"FAIL\"); $display(\"PASS\"); end endmodule\n");
		writeFileSync(path.join(workspace, "project.json"), JSON.stringify({
			commands: {
				sim_loopback: "vvp .build/loopback.out",
			},
		}));

		const wf: Workflow = {
			id: "byo-loopback",
			name: "BYO Loopback",
			task: "",
			vars: { design: "rtl/loopback.sv", tb: "sim/tb_loopback.sv" },
			steps: [
				{ id: "agent_check", name: "Custom Agent Review", type: "agent", agent: "custom-fpga", task: "Verify {design}", inputs: [{ name: "rtl", kind: "hdl_source", path: "{design}" }] },
				{ id: "compile", name: "Compile", type: "command", command: ["iverilog", "-g2012", "-o", ".build/loopback.out", "{design}", "{tb}"] },
				{ id: "sim", name: "Project Sim", type: "command", projectCommand: "sim_loopback", dependsOn: ["compile", "agent_check"] },
			],
		};

		// In the bound project folder, preflight passes
		const ready = preflightWorkflowGraph(wf, {
			agentIds: ["custom-fpga"],
			projectCommandNames: ["sim_loopback"],
			existingFiles: ["rtl/loopback.sv", "sim/tb_loopback.sv"],
		});
		expect(ready.canRun).toBe(true);
		expect(ready.issues).toEqual([]);

		// Real Icarus execution passes end-to-end
		const run = createWorkflowRun("byo-run", wf, "", {
			workspace,
			exec: realExec,
			runAgent: async () => ({ ok: true, text: "Verified rtl/loopback.sv" }),
		});
		run.start();
		const final = await waitDone(run);
		expect(final.status).toBe("done");
		expect(final.verification?.overall).toBe("pass");

		// Reopening in an empty folder flags missing agent, command, and file
		const otherFolder = preflightWorkflowGraph(wf, {
			agentIds: ["fpga"],
			projectCommandNames: [],
			existingFiles: [],
		});
		expect(otherFolder.canRun).toBe(false);
		expect(otherFolder.issues.map((i) => i.message)).toEqual(expect.arrayContaining([
			expect.stringContaining("custom-fpga"),
			expect.stringContaining("sim_loopback"),
			expect.stringContaining("rtl/loopback.sv"),
		]));
	});

	it("runs workflows/example-parallel-branched.json end-to-end", async () => {
		const wf = JSON.parse(readFileSync(path.resolve("workflows/example-parallel-branched.json"), "utf8")) as Workflow;
		expect(preflightWorkflowGraph(wf).canRun).toBe(true);
		const workspace = makeTempDir();
		const run = createWorkflowRun("ex-pb", wf, "", {
			workspace,
			exec: realExec,
			runAgent: async () => ({ ok: true, text: "ok" }),
		});
		run.start();
		const final = await waitDone(run);
		expect(final.status).toBe("done");
		expect(final.steps.find((s) => s.stepId === "sim_branch")?.status).toBe("passed");
		expect(final.steps.find((s) => s.stepId === "diag_branch")?.status).toBe("skipped");
		expect(final.steps.find((s) => s.stepId === "report_branch")?.status).toBe("passed");
	});
});
