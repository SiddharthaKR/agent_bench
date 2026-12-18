import { spawnSync } from "node:child_process";
import { cp, mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { withIcarusOnPath } from "../desktop/icarus-path.mjs";
import { createEngine } from "../src/engine.ts";
import { prepareAutoFactory } from "../src/factory/auto.ts";
import type { Workflow, WorkflowRunState } from "../src/shared/api.ts";

// REL3-A1/A6: Stop, restart, project switch and re-running a saved automatic task through the engine's workflow API.
const fixture = path.resolve(import.meta.dirname, "fixtures", "projects", "fifo-nested");
const request = "Run the factory to change FIFO depth from 16 to 32.";
const env = withIcarusOnPath();
const hasIcarus = spawnSync("iverilog", ["-V"], { env }).status === 0;
let root: string;
let folder: string;

beforeEach(async () => {
	root = await mkdtemp(path.join(tmpdir(), "factory-auto-engine-"));
	folder = path.join(root, "project");
	await cp(fixture, folder, { recursive: true });
	for (const agent of ["fpga", "factory-testbench", "verifier"]) await cp(path.resolve("agents", agent), path.join(root, "agents", agent), { recursive: true });
	await writeFile(path.join(root, "config.json"), JSON.stringify({ commands: { compile: ["echo"], simulate: ["echo"] }, servers: { local: { model: "m", baseUrl: "http://fake" } } }));
	const key = Object.keys(env).find((k) => k.toLowerCase() === "path")!;
	vi.stubEnv(key, env[key]);
});
afterEach(async () => {
	vi.unstubAllEnvs();
	await rm(root, { recursive: true, force: true });
});

/** Every worker request waits until its run is stopped. */
function hangingModel() {
	let requests = 0;
	return {
		requests: () => requests,
		fetchFn: (_url: unknown, init?: RequestInit) => {
			requests++;
			return new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), { once: true }));
		},
	};
}

async function prepared(): Promise<Workflow> {
	const result = await prepareAutoFactory(folder, request);
	if (!result.ok) throw new Error(result.text);
	return result.workflow;
}

function settle(run: { state: WorkflowRunState; subscribe(fn: (event: { type: string; state?: WorkflowRunState }) => void): () => void }, statuses: string[]) {
	return new Promise<void>((resolve) => {
		const check = () => { if (statuses.includes(run.state.status)) { off(); resolve(); } };
		const off = run.subscribe(check);
		check();
	});
}

it("stops at the first check without any worker call when the simulator is unavailable", async () => {
	const key = Object.keys(process.env).find((k) => k.toLowerCase() === "path")!;
	vi.stubEnv(key, path.dirname(process.execPath));
	const model = hangingModel();
	const engine = createEngine({ root, defaultFolder: folder, fetchFn: model.fetchFn });
	const run = await engine.createWorkflowRun({ workflow: await prepared(), task: request, folder, server: "local" });
	run.start();
	await settle(run, ["failed", "done", "stopped"]);
	expect(run.state.status).toBe("failed");
	expect(run.state.steps.find((s) => s.stepId === "baseline")?.text).toMatch(/could not run iverilog/);
	expect(model.requests()).toBe(0);
	expect(run.state.verifiedCandidate).toBeUndefined();
}, 60000);

describe.skipIf(!hasIcarus)("automatic factory runs in the engine", () => {
	it("re-runs a saved automatic task by preparing its inputs again", async () => {
		const model = hangingModel();
		const engine = createEngine({ root, defaultFolder: folder, fetchFn: model.fetchFn });
		const run = await engine.createWorkflowRun({ workflow: await prepared(), task: request, folder, server: "local" });
		run.start();
		await vi.waitFor(() => expect(model.requests()).toBeGreaterThan(0), { timeout: 30000 });
		// The baseline check found the generated inputs, so the run reached its first worker.
		expect(run.state.factory?.checks.map((c) => [c.stepId, c.passed])).toEqual([["baseline", true]]);
		run.stop();
		await settle(run, ["stopped", "failed"]);
	}, 60000);

	it("refuses to re-run a saved automatic task after the project changed", async () => {
		const saved = await prepared();
		await writeFile(path.join(folder, "hw", "rtl", "extra_fifo.sv"), "module extra_fifo; endmodule\n");
		const xpr = path.join(folder, "hw", "vivado", "fifo_demo_prj", "fifo_demo_prj.xpr");
		await writeFile(xpr, (await readFile(xpr, "utf8")).replace(`<File Path="$PPRDIR/../../rtl/stream_top.sv">`, `<File Path="$PPRDIR/../../rtl/extra_fifo.sv"/>\n      <File Path="$PPRDIR/../../rtl/stream_top.sv">`));
		const engine = createEngine({ root, defaultFolder: folder, fetchFn: hangingModel().fetchFn });
		await expect(engine.createWorkflowRun({ workflow: saved, task: request, folder, server: "local" })).rejects.toThrow(/project changed since this automatic task was prepared/);
	});

	it("stops a running task, then resumes the same candidate after a restart but never from another project", async () => {
		const model = hangingModel();
		const engine = createEngine({ root, defaultFolder: folder, fetchFn: model.fetchFn });
		const workflow = await prepared();
		const run = await engine.createWorkflowRun({ workflow, task: request, folder, server: "local" });
		run.start();
		await vi.waitFor(() => expect(model.requests()).toBeGreaterThan(0), { timeout: 30000 });
		run.stop();
		await settle(run, ["stopped", "failed"]);
		expect(run.state.status).toBe("stopped");
		const candidate = run.state.factory!.workspace;
		const sourceTop = await readFile(path.join(folder, "hw", "rtl", "stream_top.sv"), "utf8");
		expect(await readFile(path.join(candidate, "project.json"), "utf8")).toContain("bench-auto-sim.mjs");
		await expect(readFile(path.join(folder, "project.json"), "utf8")).rejects.toThrow();

		// A different project with the same file names cannot take over the stopped run.
		const other = path.join(root, "other");
		await cp(fixture, other, { recursive: true });
		await writeFile(path.join(other, "hw", "rtl", "stream_top.sv"), sourceTop.replace("in_ready = !full", "in_ready = 1'b1"));
		const restarted = createEngine({ root, defaultFolder: folder, fetchFn: hangingModel().fetchFn });
		await expect(restarted.createWorkflowRun({ workflow, task: request, folder: other, server: "local", id: run.id, restore: run.state } as Parameters<typeof restarted.createWorkflowRun>[0])).rejects.toThrow(/original project/);

		// The original project resumes the same sealed candidate, keeping the baseline evidence.
		const resumed = await restarted.createWorkflowRun({ workflow, task: request, folder, server: "local", id: run.id, restore: run.state } as Parameters<typeof restarted.createWorkflowRun>[0]);
		expect(resumed.state.factory?.workspace ?? candidate).toBe(candidate);
		expect(await readdir(path.join(root, "runs", "factory"))).toEqual([run.id]);
		expect(await readFile(path.join(folder, "hw", "rtl", "stream_top.sv"), "utf8")).toBe(sourceTop);
	}, 60000);
});
