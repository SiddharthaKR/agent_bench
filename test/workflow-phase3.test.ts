import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createWorkflowRun } from "../src/workflow.ts";
import { draftWorkflow } from "../src/workflow-draft.ts";
import type { Workflow } from "../src/shared/api.ts";
import type { Exec } from "../src/types.ts";

const tempDirs: string[] = [];

function makeTempDir(): string {
	const dir = mkdtempSync(path.join(tmpdir(), "ab-wf-p3-"));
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

function scriptedFetch(replyText: string): typeof fetch {
	return (async () => new Response(JSON.stringify({
		choices: [{ message: { role: "assistant", content: replyText } }],
	}), { status: 200, headers: { "content-type": "application/json" } })) as unknown as typeof fetch;
}

describe("Phase 3 artifact staging, verifiedCandidate, and AI connection helper", () => {
	it("stages explicit input artifacts (stageAs) before running a command step", async () => {
		const workspace = makeTempDir();
		mkdirSync(path.join(workspace, "rtl"), { recursive: true });
		writeFileSync(path.join(workspace, "rtl", "capture.sv"), "module capture; endmodule\n");

		const wf: Workflow = {
			id: "stage-test",
			name: "Stage test",
			task: "",
			vars: {},
			steps: [{
				id: "sim",
				name: "Run sim",
				type: "command",
				command: ["echo", "PASS"],
				inputs: [{ name: "design", kind: "hdl_source", path: "rtl/capture.sv", stageAs: "rtl/top.sv" }],
			}],
		};

		const okExec: Exec = async () => ({ code: 0, stdout: "PASS\n", stderr: "", timedOut: false, notFound: false });
		const runAgent = async () => ({ ok: true, text: "ok" });
		const run = createWorkflowRun("stage-run", wf, "", { workspace, exec: okExec, runAgent });
		run.start();
		const finalState = await waitDone(run);
		expect(finalState.status).toBe("done");
		expect(readFileSync(path.join(workspace, "rtl", "top.sv"), "utf8")).toContain("module capture");
	});

	it("preserves a verified prior candidate when a later round/attempt fails", async () => {
		const workspace = makeTempDir();
		let calls = 0;
		const wf: Workflow = {
			id: "candidate-test",
			name: "Candidate test",
			task: "",
			vars: {},
			steps: [
				{ id: "check1", name: "Check 1", type: "command", command: ["echo", "c1"] },
				{ id: "check2", name: "Check 2", type: "command", command: ["echo", "c2"], pause: true, onFail: { goTo: "check1", maxRounds: 1 } },
				{ id: "summary", name: "Summary", type: "agent", agent: "fpga", task: "Summarize" },
			],
		};

		const exec: Exec = async () => {
			calls++;
			// Round 1 (calls 1 & 2): both pass (pauses after check2); Round 2 (when resumed): check2 fails
			if (calls <= 2) return { code: 0, stdout: "PASS", stderr: "", timedOut: false, notFound: false };
			return { code: 1, stdout: "FAIL", stderr: "", timedOut: false, notFound: false };
		};

		const run = createWorkflowRun("cand-run", wf, "", { workspace, exec, runAgent: async () => ({ ok: true, text: "ok" }) });
		run.start();
		const round1 = await waitDone(run);
		expect(round1.status).toBe("paused");
		expect(round1.verifiedCandidate).toEqual({ round: 1, checkStepIds: ["check1", "check2"] });

		// Resume from check1 for a second attempt that fails: verifiedCandidate from round 1 remains identifiable.
		run.resume("check1");
		const round2 = await waitDone(run);
		expect(round2.status).toBe("failed");
		expect(round2.verifiedCandidate).toEqual({ round: 1, checkStepIds: ["check1", "check2"] });
	});

	it("verifies scripted AI connection helper: direct binding, proposed adapter + passing check, and unresolved missing fact", async () => {
		const workspace = makeTempDir();
		const servers = { local: { baseUrl: "http://127.0.0.1:1/v1", model: "fake" } };
		const agents = [{ id: "fpga", name: "FPGA", tools: ["read_file", "write_file"], skills: [] }];

		// 1. Direct binding suggestion
		const directRes = await draftWorkflow({
			goal: "Bind rtl/capture.sv directly to sim",
			folder: workspace,
			servers,
			agents,
			examples: [],
			fetchFn: scriptedFetch(JSON.stringify({
				id: "direct-bind",
				name: "Direct bind",
				task: "",
				vars: { design: "rtl/capture.sv" },
				steps: [
					{ id: "rtl", name: "Build RTL", type: "agent", agent: "fpga", task: "Edit {design}" },
					{ id: "sim", name: "Simulate", type: "command", command: ["iverilog", "-g2012", "{design}"] },
				],
			})),
		});
		expect(directRes.ok).toBe(true);
		if (directRes.ok) expect(directRes.workflow.vars.design).toBe("rtl/capture.sv");

		// 2. Proposed adapter that needs review + passing check
		const adapterRes = await draftWorkflow({
			goal: "Insert adapter wrapper between rtl/capture.sv and sim expecting top.sv",
			folder: workspace,
			servers,
			agents,
			examples: [],
			fetchFn: scriptedFetch(JSON.stringify({
				id: "adapter-flow",
				name: "Adapter flow",
				task: "",
				vars: {},
				steps: [
					{ id: "adapt", name: "Wrap capture as top", type: "agent", agent: "fpga", task: "Wrap rtl/capture.sv into rtl/top.sv", adapter: true },
					{ id: "check", name: "Compile wrapper", type: "command", command: ["iverilog", "-g2012", "rtl/top.sv"] },
				],
			})),
		});
		expect(adapterRes.ok).toBe(true);
		if (adapterRes.ok) {
			expect(adapterRes.newCommands.length).toBeGreaterThan(0); // Proposed command needs review before saving
			expect(adapterRes.workflow.steps[0]?.adapter).toBe(true);
		}

		// 3. Missing fact stays unresolved (invalid JSON / unresolved error)
		const missingRes = await draftWorkflow({
			goal: "Connect unknown board pinout",
			folder: workspace,
			servers,
			agents,
			examples: [],
			fetchFn: scriptedFetch("UNRESOLVED: missing board constraint file"),
		});
		expect(missingRes.ok).toBe(false);
	});
});
