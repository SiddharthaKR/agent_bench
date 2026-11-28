import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it } from "vitest";
import { createWorkflowRun, validateWorkflow } from "../src/workflow.ts";
import type { Workflow } from "../src/shared/api.ts";
import type { Exec } from "../src/types.ts";

const tempDirs: string[] = [];

function makeTempDir(): string {
	const dir = mkdtempSync(path.join(tmpdir(), "ab-wf-par-"));
	tempDirs.push(dir);
	return dir;
}
import path from "node:path";

afterEach(() => {
	while (tempDirs.length) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

const okExec: Exec = async () => ({ code: 0, stdout: "ok", stderr: "", timedOut: false, notFound: false });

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

describe("parallel workflow steps", () => {
	it("refuses a parallel group that puts two agent steps on the same server", () => {
		const wfSameExplicit: Workflow = {
			id: "par-same",
			name: "Same server",
			task: "build",
			vars: {},
			steps: [
				{ id: "a", name: "RTL", type: "agent", agent: "fpga", task: "rtl", server: "s1", parallel: "gen" },
				{ id: "b", name: "TB", type: "agent", agent: "fpga", task: "tb", server: "s1", parallel: "gen" },
			],
		};
		expect(validateWorkflow(wfSameExplicit, ["s1", "s2"], "s1").some((p) => /same server/i.test(p))).toBe(true);

		const wfSameDefault: Workflow = {
			id: "par-default",
			name: "Same default",
			task: "build",
			vars: {},
			steps: [
				{ id: "a", name: "RTL", type: "agent", agent: "fpga", task: "rtl", parallel: "gen" },
				{ id: "b", name: "TB", type: "agent", agent: "fpga", task: "tb", server: "s1", parallel: "gen" },
			],
		};
		expect(validateWorkflow(wfSameDefault, ["s1", "s2"], "s1").some((p) => /same server/i.test(p))).toBe(true);

		const wfDifferent: Workflow = {
			id: "par-ok",
			name: "Diff servers",
			task: "build",
			vars: {},
			steps: [
				{ id: "a", name: "RTL", type: "agent", agent: "fpga", task: "rtl", server: "s1", parallel: "gen" },
				{ id: "b", name: "TB", type: "agent", agent: "fpga", task: "tb", server: "s2", parallel: "gen" },
				{ id: "c", name: "Check", type: "command", command: ["echo", "ok"], parallel: "gen" },
			],
		};
		expect(validateWorkflow(wfDifferent, ["s1", "s2"], "s1")).toEqual([]);
	});

	it("runs consecutive steps in a parallel group overlapping in time and waits before the next step", async () => {
		const workspace = makeTempDir();
		const wf: Workflow = {
			id: "par-overlap",
			name: "Overlap",
			task: "build",
			vars: {},
			steps: [
				{ id: "a", name: "RTL", type: "agent", agent: "fpga", task: "rtl", server: "s1", parallel: "gen" },
				{ id: "b", name: "TB", type: "agent", agent: "fpga", task: "tb", server: "s2", parallel: "gen" },
				{ id: "c", name: "Join", type: "agent", agent: "fpga", task: "join", server: "s1" },
			],
		};
		let active = 0;
		let maxActive = 0;
		const order: string[] = [];
		const run = createWorkflowRun("r1", wf, "build", {
			workspace,
			exec: okExec,
			knownServers: ["s1", "s2"],
			defaultServer: "s1",
			runAgent: async (step) => {
				order.push(`start:${step.id}`);
				active++;
				maxActive = Math.max(maxActive, active);
				await new Promise((r) => setTimeout(r, step.id === "a" ? 80 : step.id === "b" ? 60 : 10));
				active--;
				order.push(`end:${step.id}`);
				return { ok: true, text: `done ${step.id}` };
			},
		});
		run.start();
		const state = await waitDone(run);
		expect(state.status).toBe("done");
		expect(maxActive).toBe(2);
		const joinStart = order.indexOf("start:c");
		expect(joinStart).toBeGreaterThan(order.indexOf("end:a"));
		expect(joinStart).toBeGreaterThan(order.indexOf("end:b"));
	});

	it("jumps on onFail only after the whole parallel group finishes", async () => {
		const workspace = makeTempDir();
		const wf: Workflow = {
			id: "par-onfail",
			name: "OnFail",
			task: "build",
			vars: {},
			steps: [
				{ id: "a", name: "FastFail", type: "agent", agent: "fpga", task: "a", server: "s1", parallel: "gen", onFail: { goTo: "a", maxRounds: 2 } },
				{ id: "b", name: "SlowPass", type: "agent", agent: "fpga", task: "b", server: "s2", parallel: "gen" },
			],
		};
		const events: string[] = [];
		let round = 0;
		const run = createWorkflowRun("r2", wf, "build", {
			workspace,
			exec: okExec,
			knownServers: ["s1", "s2"],
			defaultServer: "s1",
			runAgent: async (step) => {
				if (step.id === "a") {
					round++;
					await new Promise((r) => setTimeout(r, 15));
					events.push(`end:a:${round}`);
					return { ok: round > 1, text: round > 1 ? "ok" : "fail" };
				}
				await new Promise((r) => setTimeout(r, 70));
				events.push(`end:b:${round}`);
				return { ok: true, text: "ok" };
			},
		});
		run.start();
		const state = await waitDone(run);
		expect(state.status).toBe("done");
		// Round 1: a finishes first, b finishes before round 2 starts!
		expect(events.slice(0, 2)).toEqual(["end:a:1", "end:b:1"]);
	});
});
