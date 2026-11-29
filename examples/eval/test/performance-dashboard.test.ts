import { expect, it } from "vitest";
import path from "node:path";
import { performanceWorkflow, performanceArgs, performanceSummary } from "../src/performance.ts";
import { validateWorkflow } from "../../../src/workflow.ts";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import { fillPlaceholders } from "../../../src/workflow.ts";

it("creates a portable default workflow with app-local configuration and bounded requests", () => {
	const workflow = performanceWorkflow("C:/bench root", "C:/app data");
	expect(validateWorkflow(workflow)).toEqual([]);
	expect(workflow.vars).toMatchObject({ servers: "local", seconds: "60" });
	const command = workflow.steps[0]!;
	expect(command.type === "command" && command.command).toContain(path.resolve("C:/bench root", "examples/eval/scripts/perf/dashboard.ts"));
	expect(command.type === "command" && command.command).toContain(path.resolve("C:/app data", "config.local.json"));
	expect(command.type === "command" && command.command).toContain(path.resolve("C:/bench root", "node_modules/tsx/dist/cli.mjs"));
});

it("uses repeated model arguments instead of interpreting names as shell syntax", () => {
	expect(performanceArgs(["local", "other model"], 30, "C:/out path")).toEqual(["--server", "local", "--server", "other model", "--seconds", "30", "--out", "C:/out path"]);
});

it("reports measured values and leaves failed metrics empty", () => {
	expect(performanceSummary({ servers: [{ name: "local", model: "test", ttft: { ok: true, medianMs: 120 }, decode: { ok: false }, prefill: [], concurrency: [] }] })).toEqual([{ server: "local", model: "test", ttftMs: 120, decodeTokensPerSec: null }]);
});

it("runs the default workflow from an unrelated project folder and saves measured reports", async () => {
	const dataDir = await mkdtemp(path.join(os.tmpdir(), "performance workflow "));
	const server = createServer((request, response) => {
		request.resume();
		if (request.url === "/api/v0/models") { response.setHeader("Content-Type", "application/json"); response.end(JSON.stringify({ data: [{ id: "fixture-model", loaded_context_length: 4096 }] })); return; }
		response.setHeader("Content-Type", "text/event-stream");
		response.write('data: {"choices":[{"delta":{"content":"first"}}]}\n\n');
		setTimeout(() => response.end('data: {"choices":[{"delta":{"content":" second"}}],"usage":{"completion_tokens":8,"prompt_tokens":1000}}\n\ndata: [DONE]\n\n'), 15);
	});
	try {
		await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
		const address = server.address(); if (!address || typeof address === "string") throw Error("No fixture port.");
		await writeFile(path.join(dataDir, "config.local.json"), JSON.stringify({ servers: { fixture: { model: "fixture-model", baseUrl: `http://127.0.0.1:${address.port}/v1` } } }));
		const workflow = performanceWorkflow(process.cwd(), dataDir); const step = workflow.steps[0]!;
		if (step.type !== "command" || !step.command) throw Error("Missing benchmark command.");
		const argv = step.command.map(arg => fillPlaceholders(arg, { servers: "fixture", seconds: "2" }));
		const result = await new Promise<{ code: number | null; output: string }>((resolve, reject) => {
			const child = spawn(argv[0]!, argv.slice(1), { cwd: dataDir, windowsHide: true, env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" } }); let output = "";
			child.stdout.on("data", chunk => { output += String(chunk); }); child.stderr.on("data", chunk => { output += String(chunk); });
			child.on("error", reject); child.on("close", code => resolve({ code, output }));
		});
		expect(result.code, result.output).toBe(0);
		const parent = path.join(dataDir, "runs/perf"); const folders = await readdir(parent);
		const results = JSON.parse(await readFile(path.join(parent, folders[0]!, "results.json"), "utf8"));
		expect(performanceSummary(results)[0]).toMatchObject({ server: "fixture", model: "fixture-model", ttftMs: expect.any(Number), decodeTokensPerSec: expect.any(Number) });
		expect(await readFile(path.join(parent, folders[0]!, "report.html"), "utf8")).toContain("fixture");
	} finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); await rm(dataDir, { recursive: true, force: true }); }
}, 30_000);
