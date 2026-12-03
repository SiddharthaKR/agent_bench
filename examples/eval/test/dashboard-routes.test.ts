import { describe, expect, it, vi } from "vitest";
import { createEvalDashboardRoutes } from "../src/dashboard-routes.ts";
import type { RouteContext } from "../../../src/server/http.ts";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

function harness(route: ReturnType<typeof createEvalDashboardRoutes>, method: string, pathname: string, body?: unknown, query = new URLSearchParams()) {
	let result = "";
	const response = { writeHead() {}, end(value: string) { result = value; } };
	const request = { method };
	const context = { request, response, pathname, query, sendJson: (res: typeof response, value: unknown) => res.end(JSON.stringify(value)), readJson: async () => body, method(_req: unknown, expected: string) { if (method !== expected) throw Error("wrong method"); }, record(value: unknown) { return value; } } as unknown as RouteContext;
	return { call: () => route(context), result: () => JSON.parse(result) };
}

function child() {
	const c = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill: () => boolean };
	c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.kill = () => true;
	return c;
}

describe("evaluation dashboard routes", () => {
	it("runs the performance workflow for only explicitly selected configured models", async () => {
		const temp = mkdtempSync(path.join(os.tmpdir(), "eval-dashboard-")); const spawned = child();
		const spawnFn = vi.fn((_command: string, _args: string[], _options: { env?: NodeJS.ProcessEnv }) => spawned);
		const route = createEvalDashboardRoutes({ root: process.cwd(), dataDir: temp, getEngine: () => ({ config: async () => ({ servers: [{ id: "local" }, { id: "second" }] }) }), spawnFn: spawnFn as never, catalogFn: async () => ({ suites: [{ id: "performance", ready: true, issues: [], tasks: [] }] } as never) });
		try {
			await expect(harness(route, "POST", "/api/evals/runs", { suite: "performance", server: "local", servers: ["unknown"], mode: "raw" }).call()).rejects.toThrow(/configured/);
			const post = harness(route, "POST", "/api/evals/runs", { suite: "performance", server: "local", model: "live-model", servers: ["local", "second"], mode: "raw", seconds: 20 }); await post.call();
			expect(spawnFn.mock.calls[0]?.[1]).toEqual(expect.arrayContaining(["--server", "local", "second", "--seconds", "20"]));
			expect(spawnFn.mock.calls[0]?.[1].join(" ")).toContain("dashboard.ts");
			expect(spawnFn.mock.calls[0]?.[2]).toMatchObject({ env: expect.objectContaining({ AGENT_BENCH_MODEL_OVERRIDES: JSON.stringify({ local: "live-model" }) }) });
			expect(post.result().request.model).toBe("live-model");
			writeFileSync(path.join(post.result().artifactFolder, "results.json"), JSON.stringify({ servers: [{ name: "local", model: "test", ttft: { ok: true, medianMs: 15 }, decode: { ok: true, medianTokPerSec: 30 } }] }));
			spawned.emit("close", 0);
			const detail = harness(route, "GET", `/api/evals/runs/${post.result().id}`); await detail.call();
			expect(detail.result().performance).toEqual([{ server: "local", model: "test", ttftMs: 15, decodeTokensPerSec: 30 }]);
		} finally { await route.close(); rmSync(temp, { recursive: true, force: true }); }
	});
	it("keeps bounded Unicode output readable after a restart", async () => {
		const temp = mkdtempSync(path.join(os.tmpdir(), "eval-dashboard-")); const spawned = child();
		const options = { root: process.cwd(), dataDir: temp, getEngine: () => ({ config: async () => ({ servers: [{ id: "local" }] }) }), spawnFn: (() => spawned) as never, catalogFn: async () => ({ suites: [{ id: "rtllm", ready: true, issues: [], tasks: [] }] } as never) };
		try {
			const route = createEvalDashboardRoutes(options);
			const post = harness(route, "POST", "/api/evals/runs", { suite: "rtllm", server: "local", mode: "raw" }); await post.call();
			spawned.stdout.emit("data", "波".repeat(200_000)); spawned.emit("close", 0); await route.close();
			const restarted = createEvalDashboardRoutes(options);
			const detail = harness(restarted, "GET", `/api/evals/runs/${post.result().id}`); await detail.call();
			expect(detail.result()).toMatchObject({ status: "done", output: "波".repeat(200_000) });
			await restarted.close();
		} finally { rmSync(temp, { recursive: true, force: true }); }
	});
	it("returns a complete job and launches a fixed executable argument vector", async () => {
		const temp = mkdtempSync(path.join(os.tmpdir(), "eval-dashboard-")); const spawned = child(); const spawnFn = vi.fn((_command: string, _args: string[], _options: { env?: NodeJS.ProcessEnv }) => spawned);
		const route = createEvalDashboardRoutes({ root: process.cwd(), dataDir: temp, getEngine: () => ({ config: async () => ({ servers: [{ id: "local" }] }) }), spawnFn: spawnFn as never, catalogFn: async () => ({ suites: [{ id: "rtllm", ready: true, issues: [], tasks: [] }] } as never) });
		const post = harness(route, "POST", "/api/evals/runs", { suite: "rtllm", server: "local", mode: "raw", limit: 2 });
		await post.call(); const job = post.result();
		expect(job).toMatchObject({ request: { suite: "rtllm" }, status: "running", artifactFolder: expect.any(String), output: "" });
		expect(spawnFn.mock.calls[0]?.[1]).toContain("--output");
		expect(spawnFn.mock.calls[0]?.[2]?.env?.AGENT_BENCH_CONFIG_LOCAL).toBe(path.join(temp, "config.local.json"));
		spawned.stdout.emit("data", Buffer.alloc(220_000, "z"));
		const detail = harness(route, "GET", `/api/evals/runs/${job.id}`); await detail.call(); expect(detail.result().output).toHaveLength(200_000);
		const list = harness(route, "GET", "/api/evals/runs"); await list.call(); expect(list.result()[0].output).toBe("");
		spawned.emit("close", 0); await route.close(); rmSync(temp, { recursive: true, force: true });
	});
	it("applies bounded defaults and gates launch on catalog readiness", async () => {
		const temp = mkdtempSync(path.join(os.tmpdir(), "eval-dashboard-")); const spawned = child(); const spawnFn = vi.fn(() => spawned);
		const catalogFn = vi.fn(async () => ({ suites: [{ id: "rtllm", ready: true, issues: [], tasks: [] }] } as never));
		const route = createEvalDashboardRoutes({ root: process.cwd(), dataDir: temp, getEngine: () => ({ config: async () => ({ servers: [{ id: "local" }] }) }), spawnFn: spawnFn as never, catalogFn });
		const post = harness(route, "POST", "/api/evals/runs", { suite: "rtllm", server: "local", mode: "raw" }); await post.call();
		expect(post.result().request).toMatchObject({ repeats: 1, limit: 1, seconds: 120 });
		spawned.emit("close", 0); await route.close();
		const blocked = createEvalDashboardRoutes({ root: process.cwd(), dataDir: temp, getEngine: () => ({ config: async () => ({ servers: [{ id: "local" }] }) }), spawnFn: spawnFn as never, catalogFn: async () => ({ suites: [{ id: "rtllm", ready: false, issues: ["missing"], tasks: [] }] } as never) });
		await expect(harness(blocked, "POST", "/api/evals/runs", { suite: "rtllm", server: "local", mode: "raw" }).call()).rejects.toThrow(/missing/);
		expect(spawnFn).toHaveBeenCalledTimes(1); await blocked.close(); rmSync(temp, { recursive: true, force: true });
	});
	it("rejects a second managed job while one is active", async () => {
		const temp = mkdtempSync(path.join(os.tmpdir(), "eval-dashboard-")); const spawned = child(); const route = createEvalDashboardRoutes({ root: process.cwd(), dataDir: temp, getEngine: () => ({ config: async () => ({ servers: [{ id: "local" }] }) }), spawnFn: (() => spawned) as never, catalogFn: async () => ({ suites: [{ id: "rtllm", ready: true, issues: [], tasks: [] }] } as never) });
		await harness(route, "POST", "/api/evals/runs", { suite: "rtllm", server: "local", mode: "raw" }).call();
		await expect(harness(route, "POST", "/api/evals/runs", { suite: "rtllm", server: "local", mode: "raw" }).call()).rejects.toThrow();
		await route.close(); rmSync(temp, { recursive: true, force: true });
	});
	it("keeps the process tracked when process-tree cancellation fails", async () => {
		const temp = mkdtempSync(path.join(os.tmpdir(), "eval-dashboard-")); const spawned = child();
		const route = createEvalDashboardRoutes({ root: process.cwd(), dataDir: temp, getEngine: () => ({ config: async () => ({ servers: [{ id: "local" }] }) }), spawnFn: (() => spawned) as never, killTreeFn: async () => ({ ok: false, error: "denied" }), catalogFn: async () => ({ suites: [{ id: "rtllm", ready: true, issues: [], tasks: [] }] } as never) });
		const post = harness(route, "POST", "/api/evals/runs", { suite: "rtllm", server: "local", mode: "raw" }); await post.call();
		const stopped = harness(route, "POST", `/api/evals/runs/${post.result().id}/stop`); await stopped.call();
		const detail = harness(route, "GET", `/api/evals/runs/${post.result().id}`); await detail.call();
		expect(detail.result()).toMatchObject({ status: "running", output: expect.stringContaining("denied") });
		await route.close(); rmSync(temp, { recursive: true, force: true });
	});
	it("marks persisted active jobs interrupted and ignores malformed history", async () => {
		const temp = mkdtempSync(path.join(os.tmpdir(), "eval-dashboard-")); const id = "11111111-1111-4111-8111-111111111111"; const folder = path.join(temp, "runs", "eval-jobs", id); mkdirSync(path.join(folder, "artifact"), { recursive: true });
		writeFileSync(path.join(folder, "job.json"), JSON.stringify({ id, request: { suite: "rtllm", server: "local", mode: "raw" }, status: "running", startedAt: new Date().toISOString(), output: "old", artifactFolder: path.join(folder, "artifact") }));
		const malformed = "22222222-2222-4222-8222-222222222222"; mkdirSync(path.join(temp, "runs", "eval-jobs", malformed), { recursive: true }); writeFileSync(path.join(temp, "runs", "eval-jobs", malformed, "job.json"), "{}");
		const route = createEvalDashboardRoutes({ root: process.cwd(), dataDir: temp, getEngine: () => ({ config: async () => ({ servers: [] }) }) });
		const detail = harness(route, "GET", `/api/evals/runs/${id}`); await detail.call(); expect(detail.result()).toMatchObject({ status: "interrupted", output: "" });
		await route.close(); rmSync(temp, { recursive: true, force: true });
	});
	it("confirms successful stop before recording stopped, including a close race", async () => {
		const temp = mkdtempSync(path.join(os.tmpdir(), "eval-dashboard-")); const spawned = child(); let resolveKill!: (value: { ok: boolean }) => void;
		const route = createEvalDashboardRoutes({ root: process.cwd(), dataDir: temp, getEngine: () => ({ config: async () => ({ servers: [{ id: "local" }] }) }), spawnFn: (() => spawned) as never, killTreeFn: () => new Promise(resolve => { resolveKill = resolve; }), catalogFn: async () => ({ suites: [{ id: "rtllm", ready: true, issues: [], tasks: [] }] } as never) });
		const post = harness(route, "POST", "/api/evals/runs", { suite: "rtllm", server: "local", mode: "raw" }); await post.call();
		const stop = harness(route, "POST", `/api/evals/runs/${post.result().id}/stop`); const pending = stop.call(); await Promise.resolve(); spawned.emit("close", 0); resolveKill({ ok: true }); await pending;
		const detail = harness(route, "GET", `/api/evals/runs/${post.result().id}`); await detail.call(); expect(detail.result().status).toBe("stopped");
		await route.close(); rmSync(temp, { recursive: true, force: true });
	});
	it("stops an active process tree during route shutdown", async () => {
		const temp = mkdtempSync(path.join(os.tmpdir(), "eval-dashboard-")); const spawned = child(); const killTreeFn = vi.fn(async () => ({ ok: true }));
		const route = createEvalDashboardRoutes({ root: process.cwd(), dataDir: temp, getEngine: () => ({ config: async () => ({ servers: [{ id: "local" }] }) }), spawnFn: (() => spawned) as never, killTreeFn: killTreeFn as never, catalogFn: async () => ({ suites: [{ id: "rtllm", ready: true, issues: [], tasks: [] }] } as never) });
		const post = harness(route, "POST", "/api/evals/runs", { suite: "rtllm", server: "local", mode: "raw" }); await post.call(); await route.close();
		expect(killTreeFn).toHaveBeenCalledOnce();
		const detail = harness(route, "GET", `/api/evals/runs/${post.result().id}`); await detail.call(); expect(detail.result().status).toBe("stopped");
		rmSync(temp, { recursive: true, force: true });
	});
	it("supports project opencode + ross, harness + workflow, and built-in tasks without external folders", async () => {
		const temp = mkdtempSync(path.join(os.tmpdir(), "eval-dashboard-"));
		const spawned = child();
		const spawnFn = vi.fn((_command: string, _args: string[], _options: { env?: NodeJS.ProcessEnv }) => spawned);
		const projectCatalog = async () => ({
			suites: [{
				id: "project",
				ready: true,
				issues: [],
				tasks: [
					{ id: "rtl-debug/dev-crc8-shift", name: "rtl-debug/dev-crc8-shift", set: "dev" },
					{ id: "pyrpl/clip", name: "pyrpl/clip", set: "pyrpl" },
					{ id: "zcu208/dma", name: "zcu208/dma", set: "zcu208" },
				],
			}],
			ross: { ready: true },
		});
		const route = createEvalDashboardRoutes({
			root: process.cwd(),
			dataDir: temp,
			getEngine: () => ({ config: async () => ({ servers: [{ id: "local" }] }) }),
			spawnFn: spawnFn as never,
			catalogFn: projectCatalog as never,
		});
		try {
			await expect(harness(route, "POST", "/api/evals/runs", { suite: "rtllm", server: "local", mode: "opencode" }).call()).rejects.toThrow(/project tasks/i);
			await expect(harness(route, "POST", "/api/evals/runs", { suite: "project", server: "local", mode: "opencode", workflow: "my-flow" }).call()).rejects.toThrow(/harness mode/i);
			await expect(harness(route, "POST", "/api/evals/runs", { suite: "project", server: "local", mode: "harness", ross: true }).call()).rejects.toThrow(/OpenCode mode/i);
			await expect(harness(route, "POST", "/api/evals/runs", { suite: "project", server: "local", mode: "harness", task: "pyrpl/clip" }).call()).rejects.toThrow(/PyRPL source/i);
			await expect(harness(route, "POST", "/api/evals/runs", { suite: "project", server: "local", mode: "harness", task: "zcu208/dma" }).call()).rejects.toThrow(/private target RFSoC source/i);

			const openPost = harness(route, "POST", "/api/evals/runs", { suite: "project", server: "local", mode: "opencode", ross: true, task: "rtl-debug/dev-crc8-shift" });
			await openPost.call();
			expect(spawnFn.mock.calls[0]?.[1]).toEqual(expect.arrayContaining(["--mode", "opencode", "--ross", "--task", "rtl-debug/dev-crc8-shift"]));
			spawned.emit("close", 0);

			const wfPost = harness(route, "POST", "/api/evals/runs", { suite: "project", server: "local", mode: "harness", workflow: "my-flow-ross", task: "rtl-debug/dev-crc8-shift" });
			await wfPost.call();
			expect(spawnFn.mock.calls[1]?.[1]).toEqual(expect.arrayContaining(["--mode", "harness", "--workflow", "my-flow-ross", "--task", "rtl-debug/dev-crc8-shift"]));
			spawned.emit("close", 0);
		} finally {
			await route.close();
			rmSync(temp, { recursive: true, force: true });
		}
	});
});
