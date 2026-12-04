import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Server } from "node:http";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Engine, Session, WorkflowRun } from "../src/shared/engine.ts";
import { createAppServer } from "../src/server/http.ts";
import { createPtyManager, PtyError, type PtyEvent, type PtyFactory, type PtyProcess } from "../src/pty.ts";

const execFileAsync = promisify(execFile);

function fakeEngine(): Engine {
	const session: Session = {
		id: "s1", events: [], subscribe: () => () => {},
		send: vi.fn(), stop: vi.fn(), resolve: vi.fn(), setAskFirst: vi.fn(),
	};
	const run: WorkflowRun = {
		id: "r1", events: [], state: { status: "idle", round: 1, current: null, steps: [], log: [] },
		subscribe: () => () => {}, start: vi.fn(), resume: vi.fn(), stop: vi.fn(),
	};
	return {
		config: vi.fn(async () => ({ agents: [], servers: [], defaultFolder: "project" })),
		createSession: vi.fn(async () => session),
		listWorkflows: vi.fn(async () => []),
		saveWorkflow: vi.fn(async () => {}),
		deleteWorkflow: vi.fn(async () => {}),
		createWorkflowRun: vi.fn(async () => run),
	};
}

interface FakePtyHandle extends PtyProcess {
	emitData: (data: string) => void;
	emitExit: (code: number) => void;
	written: string[];
	resizes: Array<{ cols: number; rows: number }>;
	env: Record<string, string | undefined> | undefined;
	killed: boolean;
}

function makeFakePtyFactory() {
	const spawned: FakePtyHandle[] = [];
	const factory: PtyFactory = (_file, _args, options) => {
		const dataListeners = new Set<(data: string) => void>();
		const exitListeners = new Set<(ev: { exitCode: number }) => void>();
		const written: string[] = [];
		const resizes: Array<{ cols: number; rows: number }> = [{ cols: options.cols, rows: options.rows }];
		const handle: FakePtyHandle = {
			pid: 10000 + spawned.length,
			written,
			resizes,
			env: options.env,
			killed: false,
			write(data: string) { written.push(data); },
			resize(cols: number, rows: number) { resizes.push({ cols, rows }); },
			kill() {
				handle.killed = true;
				for (const fn of exitListeners) fn({ exitCode: 0 });
			},
			onData(listener) { dataListeners.add(listener); return { dispose() { dataListeners.delete(listener); } }; },
			onExit(listener) { exitListeners.add(listener); return { dispose() { exitListeners.delete(listener); } }; },
			emitData(data: string) { for (const fn of dataListeners) fn(data); },
			emitExit(exitCode: number) { for (const fn of exitListeners) fn({ exitCode }); },
		};
		spawned.push(handle);
		return handle;
	};
	return { factory, spawned };
}

async function readSseUntil(
	url: string,
	predicate: (events: Array<{ type: string; data?: string; code?: number | null }>) => boolean,
): Promise<Array<{ type: string; data?: string; code?: number | null }>> {
	const res = await fetch(url);
	expect(res.status).toBe(200);
	const reader = res.body!.getReader();
	const decoder = new TextDecoder();
	let buffer = "";
	const events: Array<{ type: string; data?: string; code?: number | null }> = [];
	while (true) {
		const { value, done } = await reader.read();
		if (done) break;
		buffer += decoder.decode(value, { stream: true });
		const parts = buffer.split("\n\n");
		buffer = parts.pop() ?? "";
		for (const part of parts) {
			const line = part.split("\n").find((l) => l.startsWith("data: "));
			if (line) events.push(JSON.parse(line.slice(6)));
		}
		if (predicate(events)) break;
	}
	await reader.cancel();
	return events;
}

describe("pty routes (/api/pty)", () => {
	let server: Server;
	let base: string;
	let folder: string;
	let fake: ReturnType<typeof makeFakePtyFactory>;

	beforeEach(async () => {
		folder = await fs.mkdtemp(path.join(os.tmpdir(), "pty-test-"));
		fake = makeFakePtyFactory();
		server = createAppServer(fakeEngine(), { runsDirs: [folder], ptyFactory: fake.factory });
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		const addr = server.address();
		if (!addr || typeof addr === "string") throw new Error("Missing address");
		base = `http://127.0.0.1:${addr.port}`;
	});

	afterEach(async () => {
		await new Promise<void>((resolve, reject) => {
			server.close((err) => err ? reject(err) : resolve());
			server.closeAllConnections();
		});
		await fs.rm(folder, { recursive: true, force: true });
	});

	it("creates a pty, lists it, streams kept + live output + exit, accepts input, clamps resize, and kills it", async () => {
		const createRes = await fetch(`${base}/api/pty`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ folder, cols: 100, rows: 30 }),
		});
		expect(createRes.status).toBe(200);
		const { id } = await createRes.json() as { id: string };
		expect(id).toBeTruthy();

		const listRes = await fetch(`${base}/api/pty`);
		expect(listRes.status).toBe(200);
		const listed = await listRes.json() as Array<{ id: string; folder: string; title: string; alive: boolean }>;
		expect(listed).toHaveLength(1);
		expect(listed[0]).toMatchObject({ id, folder, alive: true });
		expect(listed[0]!.title.length).toBeGreaterThan(0);

		const pty = fake.spawned[0]!;
		pty.emitData("kept-1\r\n");

		// Stream starts with kept output, then receives live output, then exit.
		setTimeout(() => {
			pty.emitData("live-2\r\n");
			pty.emitExit(0);
		}, 20);

		const events = await readSseUntil(
			`${base}/api/pty/${id}/stream`,
			(evts) => evts.some((e) => e.type === "exit"),
		);
		const text = events.filter((e) => e.type === "data").map((e) => e.data).join("");
		expect(text).toContain("kept-1");
		expect(text).toContain("live-2");
		expect(events.at(-1)).toEqual({ type: "exit", code: 0 });

		// Input
		const create2 = await fetch(`${base}/api/pty`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ folder, cols: 80, rows: 24 }),
		});
		const { id: id2 } = await create2.json() as { id: string };
		const pty2 = fake.spawned[1]!;

		const inputRes = await fetch(`${base}/api/pty/${id2}/input`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ data: "echo hi\r" }),
		});
		expect(inputRes.status).toBe(200);
		expect(pty2.written).toEqual(["echo hi\r"]);

		// Resize clamped to 2..500
		const resizeRes = await fetch(`${base}/api/pty/${id2}/resize`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ cols: 1, rows: 999 }),
		});
		expect(resizeRes.status).toBe(200);
		expect(pty2.resizes.at(-1)).toEqual({ cols: 2, rows: 500 });

		// Kill
		const killRes = await fetch(`${base}/api/pty/${id2}/kill`, { method: "POST" });
		expect(killRes.status).toBe(200);
		expect(pty2.killed).toBe(true);
	});

	it("caps shells at 12 and returns 429 on the 13th", async () => {
		for (let i = 0; i < 12; i++) {
			const res = await fetch(`${base}/api/pty`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ folder, cols: 80, rows: 24 }),
			});
			expect(res.status).toBe(200);
		}
		const res13 = await fetch(`${base}/api/pty`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ folder, cols: 80, rows: 24 }),
		});
		expect(res13.status).toBe(429);
	});

	it("opens the CLI process directory in its live terminal without replaying the request", async () => {
		const cwd = path.join(folder, "folder with spaces");
		await fs.mkdir(cwd);
		const start = await fetch(`${base}/api/pty`, {
			method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ folder }),
		});
		const { id } = await start.json() as { id: string };
		const pty = fake.spawned[0]!;
		expect(pty.env?.AGENT_BENCH_TERMINAL_ID).toBe(id);
		const streamUrl = `${base}/api/pty/${id}/stream`;
		const subscription = await fetch(streamUrl);
		const reader = subscription.body!.getReader();
		try {
			await execFileAsync(process.execPath, [path.join(import.meta.dirname, "../bin/bench.mjs"), "."], {
				cwd,
				env: { ...process.env, ...pty.env },
				timeout: 6000,
			});
			const message = new TextDecoder().decode((await reader.read()).value).trim();
			expect(JSON.parse(message.slice("data: ".length)) as PtyEvent).toEqual({ type: "open-folder", folder: cwd });
		} finally {
			await reader.cancel();
		}
		pty.emitData("current output");
		const replay = await readSseUntil(streamUrl, (events) => events.some((event) => event.type === "data"));
		expect(replay).toEqual([{ type: "data", data: "current output" }]);
		expect((await fetch(`${base}/api/pty/${id}/open-folder`, {
			method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ folder: path.join(cwd, "absent") }),
		})).status).toBe(400);
	});

	it("rejects input larger than 64 KB", async () => {
		const res = await fetch(`${base}/api/pty`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ folder, cols: 80, rows: 24 }),
		});
		const { id } = await res.json() as { id: string };
		const big = "x".repeat(64 * 1024 + 1);
		const inputRes = await fetch(`${base}/api/pty/${id}/input`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ data: big }),
		});
		expect(inputRes.status).toBe(413);
	});

	it("returns 404 for unknown pty ids", async () => {
		expect((await fetch(`${base}/api/pty/missing/stream`)).status).toBe(404);
		expect((await fetch(`${base}/api/pty/missing/input`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ data: "a" }),
		})).status).toBe(404);
		expect((await fetch(`${base}/api/pty/missing/resize`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ cols: 80, rows: 24 }),
		})).status).toBe(404);
		expect((await fetch(`${base}/api/pty/missing/kill`, { method: "POST" })).status).toBe(404);
	});

	it("returns 501 when node-pty fails to load", async () => {
		const brokenServer = createAppServer(fakeEngine(), {
			runsDirs: [folder],
			ptyFactory: () => { throw new Error("missing native addon"); },
		});
		await new Promise<void>((resolve) => brokenServer.listen(0, "127.0.0.1", resolve));
		const addr = brokenServer.address() as { port: number };
		try {
			const res = await fetch(`http://127.0.0.1:${addr.port}/api/pty`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ folder, cols: 80, rows: 24 }),
			});
			expect(res.status).toBe(501);
			const body = await res.json() as { error: string };
			expect(body.error).toContain("Real terminal unavailable:");
			expect(body.error).toContain("missing native addon");
		} finally {
			await new Promise<void>((resolve, reject) => {
				brokenServer.close((err) => err ? reject(err) : resolve());
				brokenServer.closeAllConnections();
			});
		}
	});
});

let nodePtyAvailable = true;
let nodePtySkipReason = "";
try {
	await import("node-pty");
} catch (err) {
	nodePtyAvailable = false;
	nodePtySkipReason = err instanceof Error ? err.message : String(err);
}

describe("real node-pty smoke test", () => {
	it.skipIf(!nodePtyAvailable)(`spawns a real shell, runs echo hi, and sees hi${nodePtyAvailable ? "" : ` (skipped: ${nodePtySkipReason})`}`, async () => {
		const folder = await fs.mkdtemp(path.join(os.tmpdir(), "pty-real-"));
		const server = createAppServer(fakeEngine(), { runsDirs: [folder] });
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		const addr = server.address() as { port: number };
		const base = `http://127.0.0.1:${addr.port}`;
		try {
			const createRes = await fetch(`${base}/api/pty`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ folder, cols: 80, rows: 24 }),
			});
			expect(createRes.status).toBe(200);
			const { id } = await createRes.json() as { id: string };

			await fetch(`${base}/api/pty/${id}/input`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ data: "echo hi\r" }),
			});

			const events = await readSseUntil(
				`${base}/api/pty/${id}/stream`,
				(evts) => evts.filter((e) => e.type === "data").map((e) => e.data).join("").includes("hi"),
			);
			const output = events.filter((e) => e.type === "data").map((e) => e.data).join("");
			expect(output).toContain("hi");

			await fetch(`${base}/api/pty/${id}/kill`, { method: "POST" });
		} finally {
			await new Promise<void>((resolve, reject) => {
				server.close((err) => err ? reject(err) : resolve());
				server.closeAllConnections();
			});
			await fs.rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
		}
	}, 20_000);

	it("enforces the 12-terminal limit across concurrent creates and releases slots on failure", async () => {
		const { factory } = makeFakePtyFactory();
		const manager = createPtyManager({ ptyFactory: factory });
		const results = await Promise.allSettled(Array.from({ length: 13 }, () => manager.create(process.cwd())));
		const fulfilled = results.filter((r) => r.status === "fulfilled");
		const rejected = results.filter((r) => r.status === "rejected");
		expect(fulfilled).toHaveLength(12);
		expect(rejected).toHaveLength(1);
		expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(PtyError);

		let shouldFail = true;
		const flakyManager = createPtyManager({
			ptyFactory: (file, args, options) => {
				if (shouldFail) throw new Error("spawn failed");
				return factory(file, args, options);
			},
		});
		await expect(flakyManager.create(process.cwd())).rejects.toThrow(/unavailable/i);
		shouldFail = false;
		const afterFail = await Promise.all(Array.from({ length: 12 }, () => flakyManager.create(process.cwd())));
		expect(afterFail).toHaveLength(12);
	});
});
