import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer } from "../../../src/server/main.ts";

const tempDirs: string[] = [];

afterEach(async () => {
	for (const dir of tempDirs.splice(0)) {
		await rm(dir, { recursive: true, force: true });
	}
});

describe("eval plugin registration", () => {
	it("registers eval routes, results, saved eval runs, and eval workflows when examples/eval is present", async () => {
		const root = process.cwd();
		const dataDir = await mkdtemp(path.join(os.tmpdir(), "eval-plugin-"));
		tempDirs.push(dataDir);
		await mkdir(path.join(dataDir, "runs"), { recursive: true });
		await writeFile(path.join(dataDir, "config.local.json"), JSON.stringify({ servers: {} }));

		const row = { when: "2026-11-15T00:00:00Z", suite: "H", level: "medium", server: "local", model: "m", setup: "agent", pass: true, verdict: "PASS", toolCalls: 12, seconds: 41, trace: null };
		await writeFile(path.join(dataDir, "runs", "results.jsonl"), JSON.stringify(row) + "\nbroken\n");

		const evalDir = path.join(dataDir, "runs", "eval-runs");
		const finishedId = "eval-done-1";
		const interruptedId = "eval-int-1";
		await mkdir(path.join(evalDir, finishedId), { recursive: true });
		await mkdir(path.join(evalDir, interruptedId), { recursive: true });
		await mkdir(path.join(evalDir, "damaged-eval"), { recursive: true });
		await writeFile(path.join(evalDir, "damaged-eval", "run.json"), "not-json");
		await writeFile(path.join(evalDir, finishedId, "run.json"), JSON.stringify({
			id: finishedId, workflowId: "wf-1", workflowName: "WF 1", server: "local", model: "test-model", repeats: 1,
			startedAt: "2026-11-28T10:00:00.000Z", endedAt: "2026-11-28T10:01:00.000Z",
			state: { status: "done", folder: path.join(dataDir, "runs", "verilog-eval-app", "t1"), judges: [{ id: "j1", name: "Harness" }, { id: "j2", name: "Raw" }], problems: [{ key: "prob_a", problem: "prob_a", attempt: 1, status: "done", verdicts: { j1: "PASS", j2: "FAIL" }, seconds: 12 }] },
		}));
		await writeFile(path.join(evalDir, interruptedId, "run.json"), JSON.stringify({
			id: interruptedId, workflowId: "wf-1", workflowName: "WF 1", server: "local", model: "test-model", repeats: 1,
			startedAt: "2026-11-28T11:00:00.000Z",
			state: { status: "running", folder: path.join(dataDir, "runs", "verilog-eval-app", "t2"), judges: [{ id: "j1", name: "Judge" }], problems: [
				{ key: "prob_a", problem: "prob_a", attempt: 1, status: "done", verdicts: { j1: "PASS" }, seconds: 10 },
				{ key: "prob_b", problem: "prob_b", attempt: 1, status: "running", verdicts: {}, seconds: 0 },
				{ key: "prob_c", problem: "prob_c", attempt: 1, status: "waiting", verdicts: {}, seconds: 0 },
			] },
		}));

		const handle = await startServer({ root, dataDir, port: 0, host: "127.0.0.1", folder: dataDir });
		try {
			expect(await (await fetch(`${handle.url}/api/results`)).json()).toEqual([row]);
			expect((await fetch(`${handle.url}/api/results`, { method: "POST" })).status).toBe(405);

			const workflows = await (await fetch(`${handle.url}/api/workflows`)).json() as Array<{ id: string }>;
			expect(workflows.map((w) => w.id)).toEqual(expect.arrayContaining(["cheap-first", "llm-perf", "verilog-compare", "verilog-raw"]));

			const listRes = await fetch(`${handle.url}/api/verilog-eval/runs`);
			expect(listRes.status).toBe(200);
			const list = (await listRes.json()) as Array<{ id: string; status: string; doneCount: number; totalCount: number; passCount: number; judgePasses: unknown }>;
			expect(list.map((r) => ({ id: r.id, status: r.status, doneCount: r.doneCount, totalCount: r.totalCount, passCount: r.passCount }))).toEqual([
				{ id: interruptedId, status: "interrupted", doneCount: 1, totalCount: 3, passCount: 1 },
				{ id: finishedId, status: "done", doneCount: 1, totalCount: 1, passCount: 1 },
			]);
			expect(list.find((r) => r.id === finishedId)?.judgePasses).toEqual([{ name: "Harness", passCount: 1 }, { name: "Raw", passCount: 0 }]);

			const detailRes = await fetch(`${handle.url}/api/verilog-eval/runs/${interruptedId}`);
			expect(detailRes.status).toBe(200);
			const detail = (await detailRes.json()) as { state: { status: string; problems: Array<{ problem: string }> } };
			expect(detail.state.status).toBe("interrupted");
			expect(detail.state.problems).toHaveLength(3);

			expect((await fetch(`${handle.url}/api/verilog-eval/runs/${finishedId}`, { method: "DELETE" })).status).toBe(200);
			expect(await readdir(evalDir)).toEqual(["damaged-eval", interruptedId]);
		} finally {
			await handle.close();
		}
	});
});
