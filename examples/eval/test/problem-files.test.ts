import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer } from "../../../src/server/main.ts";
import { readProblemFiles } from "../src/problem-files.ts";

const tempDirs: string[] = [];
afterEach(async () => { for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true }); });

const judges = [{ id: "judge-harness", name: "Harness" }, { id: "judge-raw", name: "Raw" }];

async function problemFolder(root: string): Promise<string> {
	const base = path.join(root, "Prob001_zero");
	await mkdir(path.join(base, "work", "rtl", "raw"), { recursive: true });
	await writeFile(path.join(base, "work", "spec.md"), "Output zero.\n");
	await writeFile(path.join(base, "work", "rtl", "TopModule.sv"), "module TopModule(output zero); assign zero = 0; endmodule\n");
	await writeFile(path.join(base, "work", "rtl", "raw", "TopModule.sv"), "module TopModule; endmodule\n");
	return base;
}

describe("problem files", () => {
	it("lists the spec, the RTL each judge scored, non-empty logs and the raw reply", async () => {
		const root = await mkdtemp(path.join(os.tmpdir(), "problem-files-"));
		tempDirs.push(root);
		const base = await problemFolder(root);
		await mkdir(path.join(base, "judge-judge-harness"));
		await writeFile(path.join(base, "judge-judge-harness", "TopModule.sv"), "harness rtl");
		await writeFile(path.join(base, "judge-judge-harness", "compile.log"), "");
		await writeFile(path.join(base, "judge-judge-harness", "simulate.log"), "Mismatches: 0 in 20 samples\n");
		await mkdir(path.join(base, "judge-judge-raw"));
		await writeFile(path.join(base, "judge-judge-raw", "judge.log"), "No candidate file saved.\n");
		await mkdir(path.join(base, "raw-raw"));
		await writeFile(path.join(base, "raw-raw", "reply.txt"), "I cannot do that.");

		expect(readProblemFiles(base, judges).map(({ label, path }) => ({ label, path }))).toEqual([
			{ label: "Spec", path: "work/spec.md" },
			{ label: "Harness: RTL", path: "judge-judge-harness/TopModule.sv" },
			{ label: "Harness: simulation log", path: "judge-judge-harness/simulate.log" },
			{ label: "Raw: judge log", path: "judge-judge-raw/judge.log" },
			{ label: "Raw reply", path: "raw-raw/reply.txt" },
		]);
	});

	it("shows the design files in progress before any judge has run, and cuts long files", async () => {
		const root = await mkdtemp(path.join(os.tmpdir(), "problem-files-"));
		tempDirs.push(root);
		const base = await problemFolder(root);
		await writeFile(path.join(base, "work", "rtl", "big.v"), "x".repeat(300 * 1024));
		const files = readProblemFiles(base, judges);
		expect(files.map((file) => file.label)).toEqual(["Spec", "rtl/TopModule.sv", "rtl/big.v", "rtl/raw/TopModule.sv"]);
		const big = files.find((file) => file.label === "rtl/big.v")!;
		expect(big.truncated).toBe(true);
		expect(big.text).toHaveLength(256 * 1024);
	});

	it("serves a saved run's problem files and refuses folders outside the run", async () => {
		const dataDir = await mkdtemp(path.join(os.tmpdir(), "problem-files-route-"));
		tempDirs.push(dataDir);
		await writeFile(path.join(dataDir, "config.local.json"), JSON.stringify({ servers: {} }));
		const folder = path.join(dataDir, "runs", "verilog-eval-app", "t1");
		const base = await problemFolder(folder);
		const outside = await problemFolder(path.join(dataDir, "elsewhere"));
		await mkdir(path.join(dataDir, "runs", "eval-runs", "run-1"), { recursive: true });
		await writeFile(path.join(dataDir, "runs", "eval-runs", "run-1", "run.json"), JSON.stringify({
			id: "run-1", workflowId: "verilog-compare", workflowName: "Compare", server: "local", model: "m", repeats: 1,
			startedAt: "2026-12-01T10:00:00.000Z", endedAt: "2026-12-01T10:01:00.000Z",
			state: { status: "done", folder, judges, problems: [
				{ key: "Prob001_zero", problem: "Prob001_zero", attempt: 1, status: "done", verdicts: {}, seconds: 3, workspace: path.join(base, "work") },
				{ key: "Prob002_out", problem: "Prob002_out", attempt: 1, status: "done", verdicts: {}, seconds: 3, workspace: path.join(outside, "work") },
				{ key: "Prob003_wait", problem: "Prob003_wait", attempt: 1, status: "waiting", verdicts: {}, seconds: 0 },
			] },
		}));
		const handle = await startServer({ root: process.cwd(), dataDir, port: 0, host: "127.0.0.1", folder: dataDir });
		try {
			const ok = await fetch(`${handle.url}/api/verilog-eval/runs/run-1/files?problem=Prob001_zero`);
			expect(ok.status).toBe(200);
			expect(((await ok.json()) as Array<{ label: string }>).map((file) => file.label)).toEqual(["Spec", "rtl/TopModule.sv", "rtl/raw/TopModule.sv"]);
			expect((await fetch(`${handle.url}/api/verilog-eval/runs/run-1/files?problem=Prob002_out`)).status).toBe(400);
			expect((await fetch(`${handle.url}/api/verilog-eval/runs/run-1/files?problem=Prob003_wait`)).status).toBe(404);
			expect((await fetch(`${handle.url}/api/verilog-eval/runs/missing/files?problem=Prob001_zero`)).status).toBe(404);
		} finally {
			await handle.close();
		}
	});
});
