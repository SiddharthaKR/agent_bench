import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadAgent } from "../src/agent.ts";
import { realExec } from "../src/tools/index.ts";
import { vivadoBuild } from "../src/tools/vivado_build.ts";
import { recoverJobs, vivadoJob, type JobRecord } from "../src/tools/vivado_job.ts";
import type { ToolContext } from "../src/types.ts";

const tempDirs: string[] = [];
const saved = { viv: process.env.AGENT_BENCH_VIVADO, sleep: process.env.FAKE_SLEEP_MS };
async function tmp(prefix: string): Promise<string> {
	const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}
const ctx = (workspace: string, signal?: AbortSignal): ToolContext => ({ workspace, exec: realExec, commands: { compile: [], simulate: [] }, signal });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// A Vivado that walks through the stages slowly: each of synth, opt, place and route takes FAKE_SLEEP_MS.
const FAKE = `import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
const a = process.argv.slice(2);
const [outdir, bit] = a.slice(a.indexOf("-tclargs") + 1);
writeFileSync(path.join(outdir, "fake.pid"), String(process.pid));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const ms = Number(process.env.FAKE_SLEEP_MS || 300);
for (const s of ["read", "synth", "opt", "place", "route"]) {
  console.log("AB_STAGE " + s + " begin");
  await wait(s === "read" ? 0 : ms);
  console.log("AB_STAGE " + s + " ok");
}
writeFileSync(path.join(outdir, "utilization.rpt"), "| CLB LUTs | 1 | 0 | 0 | 2 | 0.1 |\\n");
writeFileSync(bit, "BIT");
console.log("AB_STAGE done ok");
console.log("AB_FLOW ok");
`;

async function setupFake(): Promise<string> {
	const dir = await tmp("viv-job-fake-");
	await writeFile(path.join(dir, "fake.mjs"), FAKE);
	if (process.platform === "win32") {
		const bat = path.join(dir, "vivado.cmd");
		await writeFile(bat, `@echo off\r\nnode "%~dp0fake.mjs" %*\r\n`);
		return bat;
	}
	const sh = path.join(dir, "vivado");
	await writeFile(sh, `#!/bin/sh\nexec node "$(dirname "$0")/fake.mjs" "$@"\n`);
	await chmod(sh, 0o755);
	return sh;
}

async function project(): Promise<string> {
	const ws = await tmp("viv-job-ws-");
	await mkdir(path.join(ws, "rtl"));
	await writeFile(path.join(ws, "rtl", "top.sv"), "module top; endmodule\n");
	return ws;
}

afterEach(async () => {
	for (const [k, v] of [["AGENT_BENCH_VIVADO", saved.viv], ["FAKE_SLEEP_MS", saved.sleep]] as const) {
		if (v === undefined) delete process.env[k]; else process.env[k] = v;
	}
	while (tempDirs.length) await rm(tempDirs.pop()!, { recursive: true, force: true }).catch(() => undefined);
});

const args = { top: "top", part: "xcku5p-ffvb676-2-e", sources: "rtl/top.sv", stage: "impl", background: "true" };
const jobFile = (ws: string, n = 1) => path.join(ws, "runs/vivado_build/top/attempts", String(n), "job.json");
const readJobFile = async (ws: string, n = 1) => JSON.parse(await readFile(jobFile(ws, n), "utf8")) as JobRecord;
async function until<T>(read: () => Promise<T | undefined>, ms = 15_000): Promise<T> {
	const end = Date.now() + ms;
	for (;;) {
		const v = await read().catch(() => undefined);
		if (v !== undefined) return v;
		if (Date.now() > end) throw new Error("timed out waiting");
		await sleep(50);
	}
}
const isDead = (pid: number) => { try { process.kill(pid, 0); return false; } catch { return true; } };

describe("vivado_build background jobs", () => {
	it("returns a job id within a second while a slow build goes on, and follows it to the end", async () => {
		process.env.AGENT_BENCH_VIVADO = await setupFake();
		process.env.FAKE_SLEEP_MS = "1500";
		const ws = await project();
		const t0 = Date.now();
		const progress: string[] = [];
		const r = await vivadoBuild.run(args, { ...ctx(ws), onBuildProgress: (job) => { progress.push(`${job.state}:${job.stage}`); } });
		expect(Date.now() - t0).toBeLessThan(1000);
		expect(r.ok, r.text).toBe(true);
		expect(r.text).toContain("top-1");
		const started = await readJobFile(ws);
		expect(started).toMatchObject({ id: "top-1", top: "top", attempt: 1, target: "impl" });
		expect(["queued", "running"]).toContain(started.state);
		const mid = await until(async () => { const j = await readJobFile(ws); return j.state === "running" && j.stage === "place" ? j : undefined; });
		expect(mid.pid).toBeGreaterThan(0);
		const status = await vivadoJob.run({ action: "status", job: "top-1" }, ctx(ws));
		expect(status.text).toMatch(/top-1: running, stage (place|route)/);
		const done = await until(async () => { const j = await readJobFile(ws); return j.state === "succeeded" ? j : undefined; });
		expect(done.endedAt).not.toBeNull();
		expect(done.stage).toBe("done");
		expect(progress).toContain("running:place");
		expect(progress.at(-1)).toBe("succeeded:done");
		const rec = JSON.parse(await readFile(path.join(ws, "runs/vivado_build/top/attempts/1/build.json"), "utf8")) as { ok: boolean };
		expect(rec.ok).toBe(true);
		const list = await vivadoJob.run({ action: "list" }, ctx(ws));
		expect(list.text).toContain("top-1: succeeded");
	}, 30_000);

	it("cancel stops Vivado and its children and records cancelled", async () => {
		process.env.AGENT_BENCH_VIVADO = await setupFake();
		process.env.FAKE_SLEEP_MS = "60000";
		const ws = await project();
		await vivadoBuild.run(args, ctx(ws));
		const running = await until(async () => { const j = await readJobFile(ws); return j.state === "running" && j.pid ? j : undefined; });
		// The job PID is published before the fixture child initializes. Wait for
		// that child so this test actually checks descendant termination too.
		const fakePid = await until(async () => {
			const pid = Number(await readFile(path.join(ws, "runs/vivado_build/top/attempts/1/fake.pid"), "utf8"));
			return pid > 0 ? pid : undefined;
		});
		const r = await vivadoJob.run({ action: "cancel", job: "top-1" }, ctx(ws));
		expect(r.ok).toBe(true);
		const after = await readJobFile(ws);
		expect(after.state).toBe("cancelled");
		expect(after.endedAt).not.toBeNull();
		await until(async () => (isDead(running.pid!) ? true : undefined), 5000);
		await until(async () => (isDead(fakePid) ? true : undefined), 5000);
		const rec = JSON.parse(await readFile(path.join(ws, "runs/vivado_build/top/attempts/1/build.json"), "utf8")) as { ok: boolean; failure?: string };
		expect(rec).toMatchObject({ ok: false, failure: "cancelled" });
		expect((await vivadoJob.run({ action: "cancel", job: "top-1" }, ctx(ws))).text).toContain("already cancelled");
	}, 30_000);

	it("the turn's own abort signal does not stop a background build", async () => {
		process.env.AGENT_BENCH_VIVADO = await setupFake();
		process.env.FAKE_SLEEP_MS = "400";
		const ws = await project();
		const turn = new AbortController();
		await vivadoBuild.run(args, ctx(ws, turn.signal));
		turn.abort();
		const done = await until(async () => { const j = await readJobFile(ws); return ["succeeded", "failed", "cancelled"].includes(j.state) ? j : undefined; });
		expect(done.state).toBe("succeeded");
	}, 30_000);

	it("the default stays blocking and writes no job", async () => {
		process.env.AGENT_BENCH_VIVADO = await setupFake();
		process.env.FAKE_SLEEP_MS = "10";
		const ws = await project();
		const r = await vivadoBuild.run({ ...args, background: undefined as unknown as string }, ctx(ws));
		expect(r.ok).toBe(true);
		expect(r.text).toContain("OK: vivado_build impl");
		expect(existsSync(jobFile(ws))).toBe(false);
	});
});

describe("vivado jobs after an app restart", () => {
	async function fakeJob(ws: string, attempt: number, patch: Partial<JobRecord>) {
		const dir = path.join(ws, "runs/vivado_build/top/attempts", String(attempt));
		await mkdir(dir, { recursive: true });
		const rec: JobRecord = { id: `top-${attempt}`, top: "top", attempt, target: "bitstream", stage: "route", state: "running", pid: 2_000_000_000, startedAt: "2026-12-15T00:00:00.000Z", endedAt: null, dir: `runs/vivado_build/top/attempts/${attempt}`, ...patch };
		await writeFile(path.join(dir, "job.json"), JSON.stringify(rec));
	}

	it("a running job whose pid is gone becomes interrupted, never running forever", async () => {
		const ws = await project();
		await fakeJob(ws, 1, {});
		await fakeJob(ws, 2, { pid: null, state: "queued" });
		await fakeJob(ws, 3, { pid: process.pid });
		await fakeJob(ws, 4, { state: "succeeded", endedAt: "2026-12-15T01:00:00.000Z", pid: null });
		const status = await vivadoJob.run({ action: "status", job: "top-1" }, ctx(ws));
		expect(status.text).toContain("top-1: interrupted");
		expect((await readJobFile(ws, 1)).state).toBe("interrupted");
		expect((await readJobFile(ws, 1)).endedAt).not.toBeNull();
		const states = (await recoverJobs(ws)).map((j) => `${j.id}:${j.state}`);
		expect(states).toEqual(["top-1:interrupted", "top-2:interrupted", "top-3:running", "top-4:succeeded"]);
		expect((await vivadoJob.run({ action: "cancel", job: "top-1" }, ctx(ws))).text).toContain("already interrupted");
	});

	it("rejects unknown actions and unknown jobs", async () => {
		const ws = await project();
		expect((await vivadoJob.run({ action: "pause" }, ctx(ws))).ok).toBe(false);
		expect((await vivadoJob.run({ action: "status", job: "top-9" }, ctx(ws))).ok).toBe(false);
		expect((await vivadoJob.run({ action: "status", job: "../x" }, ctx(ws))).ok).toBe(false);
		expect((await vivadoJob.run({ action: "list" }, ctx(ws))).text).toContain("No vivado_build jobs");
	});
});

describe("vivado_job permissions", () => {
	it("is offered in chat exactly where vivado_build is, and never in the workflow tool list", async () => {
		for (const name of ["fpga", "fpga-cocotb"]) {
			const dir = path.resolve("agents", name);
			const file = JSON.parse(await readFile(path.join(dir, "agent.json"), "utf8")) as { tools: string[]; chatTools: string[] };
			expect(file.chatTools).toContain("vivado_build");
			expect(file.chatTools).toContain("vivado_job");
			expect(file.tools).not.toContain("vivado_job");
			expect((await loadAgent(dir)).specs.map((t) => t.name)).not.toContain("vivado_job");
			expect((await loadAgent(dir, { chat: true })).specs.map((t) => t.name)).toContain("vivado_job");
		}
	});
});

describe("server startup", () => {
	it("marks a job left running by a previous app instance as interrupted at once", async () => {
		const { startServer } = await import("../src/server/main.ts");
		const root = await tmp("viv-job-root-");
		await mkdir(path.join(root, "agents"));
		const ws = await project();
		const dir = path.join(ws, "runs/vivado_build/top/attempts/1");
		await mkdir(dir, { recursive: true });
		const rec: JobRecord = { id: "top-1", top: "top", attempt: 1, target: "bitstream", stage: "route", state: "running", pid: 2_000_000_000, startedAt: "2026-12-15T00:00:00.000Z", endedAt: null, dir: "runs/vivado_build/top/attempts/1" };
		await writeFile(path.join(dir, "job.json"), JSON.stringify(rec));
		const server = await startServer({ root, port: 0, host: "127.0.0.1", folder: ws });
		try {
			expect((await readJobFile(ws)).state).toBe("interrupted");
		} finally {
			await server.close();
		}
	});
});
