import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Server } from "node:http";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createAppServer } from "../src/server/http.ts";
import { createEngine } from "../src/engine.ts";
import { createThrottledSaver, writeJsonAtomic } from "../src/run-store.ts";
import type { Workflow } from "../src/shared/api.ts";

let root: string;
let folder: string;
let server: Server;
let base: string;
let stepLog: string[];
let holdStep2: (() => void) | undefined;
let step2Started: (() => void) | undefined;

function workflowDef(id = "wf-test"): Workflow {
	return {
		id,
		name: "Test Workflow",
		task: "First line of task\nSecond line of task",
		vars: {},
		steps: [
			{ id: "s1", name: "Step 1", type: "command", command: ["node", "-e", "process.exit(0)"] },
			{ id: "s2", name: "Step 2", type: "command", command: ["node", "-e", "process.exit(0)"] },
		],
	};
}

async function startServer(customExec?: Parameters<typeof createEngine>[0]["exec"]) {
	const engine = createEngine({
		root,
		defaultFolder: folder,
		exec: customExec ?? (async (_cmd, args) => {
			const code = args.join(" ");
			stepLog.push(code);
			if (code.includes("step2") && holdStep2) {
				step2Started?.();
				await new Promise<void>((resolve) => {
					const release = holdStep2!;
					holdStep2 = undefined;
					(globalThis as Record<string, unknown>).__releaseStep2 = resolve;
					void release;
				});
			}
			return { code: 0, stdout: "ok\n", stderr: "", timedOut: false, notFound: false };
		}),
	});
	server = createAppServer(engine, { runsDirs: [path.join(root, "runs")] });
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const addr = server.address();
	if (!addr || typeof addr === "string") throw new Error("Missing address.");
	base = `http://127.0.0.1:${addr.port}`;
}

async function closeServer() {
	server.closeAllConnections();
	await new Promise<void>((resolve) => server.close(() => resolve()));
}

beforeEach(async () => {
	root = await mkdtemp(path.join(tmpdir(), "saved-runs-"));
	folder = path.join(root, "project");
	await mkdir(folder, { recursive: true });
	await writeFile(path.join(root, "config.json"), JSON.stringify({
		commands: { compile: ["echo"], simulate: ["echo"] },
		servers: { local: { model: "test-model", baseUrl: "http://fake" } },
	}));
	stepLog = [];
	holdStep2 = undefined;
	step2Started = undefined;
	await startServer();
});

afterEach(async () => {
	((globalThis as Record<string, unknown>).__releaseStep2 as (() => void) | undefined)?.();
	delete (globalThis as Record<string, unknown>).__releaseStep2;
	await closeServer();
	await rm(root, { recursive: true, force: true });
});

function call(route: string, method = "GET", body?: unknown) {
	return fetch(base + route, {
		method,
		headers: body === undefined ? undefined : { "content-type": "application/json" },
		body: body === undefined ? undefined : JSON.stringify(body),
	});
}

it("saves and loads a workflow run round-trip with all fields", async () => {
	const wf = workflowDef();
	const res = await call("/api/runs", "POST", {
		workflow: wf,
		folder,
		server: "local",
		model: "custom-model",
		task: "Line one\nLine two",
		fromStep: "s1",
		toStep: "s2",
	});
	expect(res.status).toBe(200);
	const { id } = (await res.json()) as { id: string };

	await expect.poll(async () => {
		const r = await call(`/api/runs/${id}`);
		return ((await r.json()) as { state: { status: string } }).state.status;
	}).toBe("done");

	const file = path.join(root, "runs", "workflow-runs", id, "run.json");
	const saved = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
	expect(saved.id).toBe(id);
	expect((saved.workflow as Workflow).id).toBe("wf-test");
	expect(saved.task).toBe("Line one\nLine two");
	expect(saved.folder).toBe(path.resolve(folder));
	expect(saved.server).toBe("local");
	expect(saved.model).toBe("custom-model");
	expect(saved.fromStep).toBe("s1");
	expect(saved.toStep).toBe("s2");
	expect(typeof saved.startedAt).toBe("string");
	expect(typeof saved.endedAt).toBe("string");

	const listRes = await call("/api/runs");
	expect(listRes.status).toBe(200);
	const list = (await listRes.json()) as Array<{ id: string; workflowName: string; taskLine: string; status: string; startedAt: string; seconds: number }>;
	expect(list).toHaveLength(1);
	expect(list[0]).toMatchObject({
		id,
		workflowName: "Test Workflow",
		taskLine: "Line one",
		status: "done",
	});
	expect(typeof list[0]!.startedAt).toBe("string");
	expect(typeof list[0]!.seconds).toBe("number");
});

it("throttles saves to at most once per interval plus a final save", async () => {
	let now = 1000;
	let writes = 0;
	const saver = createThrottledSaver({
		intervalMs: 1000,
		now: () => now,
		write: () => { writes++; },
	});
	saver.schedule();
	saver.schedule();
	saver.schedule();
	expect(writes).toBe(1);
	now += 500;
	saver.schedule();
	expect(writes).toBe(1);
	saver.flush();
	expect(writes).toBe(2);
	saver.cancel();
});

it("keeps previous run.json intact if crash happens between write and rename", async () => {
	const dir = path.join(root, "atomic-test");
	await mkdir(dir, { recursive: true });
	const target = path.join(dir, "run.json");
	writeJsonAtomic(target, { version: 1, status: "running" });

	expect(() => writeJsonAtomic(target, { version: 2, status: "done" }, {
		rename: () => { throw new Error("Simulated crash before rename"); },
	})).toThrow("Simulated crash before rename");

	const intact = JSON.parse(await readFile(target, "utf8")) as { version: number; status: string };
	expect(intact).toEqual({ version: 1, status: "running" });
});

it("marks a running workflow run as interrupted after restart and resumes from its current step", async () => {
	await closeServer();
	let releaseStep2!: () => void;
	const step2Gate = new Promise<void>((resolve) => { releaseStep2 = resolve; });
	let startedStep2 = false;
	const executed: string[] = [];

	await startServer(async (_cmd, args) => {
		const tag = args.join(" ");
		executed.push(tag);
		if (tag.includes("step2")) {
			startedStep2 = true;
			await step2Gate;
		}
		return { code: 0, stdout: `ran ${tag}\n`, stderr: "", timedOut: false, notFound: false };
	});

	const wf: Workflow = {
		id: "wf-resume",
		name: "Resume Workflow",
		task: "Build design",
		vars: {},
		steps: [
			{ id: "s1", name: "Step 1", type: "command", command: ["echo", "step1"] },
			{ id: "s2", name: "Step 2", type: "command", command: ["echo", "step2"] },
			{ id: "s3", name: "Step 3", type: "command", command: ["echo", "step3"] },
		],
	};

	const res = await call("/api/runs", "POST", { workflow: wf, folder, server: "local", task: "Build design" });
	const { id } = (await res.json()) as { id: string };

	await expect.poll(() => startedStep2, { timeout: 5000 }).toBe(true);
	await expect.poll(async () => {
		try {
			const raw = JSON.parse(await readFile(path.join(root, "runs", "workflow-runs", id, "run.json"), "utf8")) as { state: { current: string | null } };
			return raw.state.current;
		} catch {
			return null;
		}
	}, { timeout: 5000, interval: 150 }).toBe("s2");
	await closeServer();
	releaseStep2();

	// Restart server with normal fast exec
	const resumedExecuted: string[] = [];
	await startServer(async (_cmd, args) => {
		const tag = args.join(" ");
		resumedExecuted.push(tag);
		return { code: 0, stdout: `ran ${tag}\n`, stderr: "", timedOut: false, notFound: false };
	});

	const listRes = await call("/api/runs");
	const list = (await listRes.json()) as Array<{ id: string; status: string }>;
	expect(list).toMatchObject([{ id, status: "interrupted" }]);

	const getRes = await call(`/api/runs/${id}`);
	expect(getRes.status).toBe(200);
	const detail = (await getRes.json()) as { state: { status: string; current: string | null } };
	expect(detail.state.status).toBe("interrupted");
	expect(detail.state.current).toBe("s2");

	const resumeRes = await call(`/api/runs/${id}/resume`, "POST", {});
	expect(resumeRes.status).toBe(200);

	await expect.poll(async () => {
		const r = await call(`/api/runs/${id}`);
		return ((await r.json()) as { state: { status: string } }).state.status;
	}).toBe("done");

	expect(resumedExecuted).toEqual(["step2", "step3"]);
});

it("skips damaged workflow-runs folders and refuses to delete a running run", async () => {
	const wf = workflowDef();
	const res1 = await call("/api/runs", "POST", { workflow: wf, folder, server: "local", task: "Done run" });
	const { id: doneId } = (await res1.json()) as { id: string };
	await expect.poll(async () => ((await (await call(`/api/runs/${doneId}`)).json()) as { state: { status: string } }).state.status).toBe("done");

	// Create damaged folders
	await mkdir(path.join(root, "runs", "workflow-runs", "broken-empty"), { recursive: true });
	await mkdir(path.join(root, "runs", "workflow-runs", "broken-json"), { recursive: true });
	await writeFile(path.join(root, "runs", "workflow-runs", "broken-json", "run.json"), "{bad json");

	const listRes = await call("/api/runs");
	expect(listRes.status).toBe(200);
	const list = (await listRes.json()) as Array<{ id: string }>;
	expect(list.map((r) => r.id)).toEqual([doneId]);

	expect((await call(`/api/runs/${doneId}`, "DELETE")).status).toBe(200);
	expect((await call(`/api/runs/${doneId}`)).status).toBe(404);

	// Now test refusing delete on a running run
	await closeServer();
	let release!: () => void;
	const gate = new Promise<void>((resolve) => { release = resolve; });
	let entered = false;
	await startServer(async () => {
		entered = true;
		await gate;
		return { code: 0, stdout: "ok\n", stderr: "", timedOut: false, notFound: false };
	});
	const res2 = await call("/api/runs", "POST", { workflow: wf, folder, server: "local", task: "Running run" });
	const { id: runId } = (await res2.json()) as { id: string };
	await expect.poll(() => entered).toBe(true);

	const delRunning = await call(`/api/runs/${runId}`, "DELETE");
	expect(delRunning.status).toBe(409);

	release();
	await expect.poll(async () => ((await (await call(`/api/runs/${runId}`)).json()) as { state: { status: string } }).state.status).toBe("done");
	expect((await call(`/api/runs/${runId}`, "DELETE")).status).toBe(200);
});

it("saves and lists VerilogEval runs, marks running ones interrupted on restart, and skips damaged folders", async () => {
	const evalDir = path.join(root, "runs", "eval-runs");
	const finishedId = "eval-done-1";
	const interruptedId = "eval-int-1";
	await mkdir(path.join(evalDir, finishedId), { recursive: true });
	await mkdir(path.join(evalDir, interruptedId), { recursive: true });
	await mkdir(path.join(evalDir, "damaged-eval"), { recursive: true });
	await writeFile(path.join(evalDir, "damaged-eval", "run.json"), "not-json");

	await writeFile(path.join(evalDir, finishedId, "run.json"), JSON.stringify({
		id: finishedId,
		workflowId: "wf-1",
		workflowName: "WF 1",
		server: "local",
		model: "test-model",
		repeats: 1,
		startedAt: "2026-11-28T10:00:00.000Z",
		endedAt: "2026-11-28T10:01:00.000Z",
		state: {
			status: "done",
			folder: path.join(root, "runs", "verilog-eval-app", "t1"),
			judges: [{ id: "j1", name: "Judge" }],
			problems: [
				{ key: "prob_a", problem: "prob_a", attempt: 1, status: "done", verdicts: { j1: "PASS" }, seconds: 12 },
			],
		},
	}));

	await writeFile(path.join(evalDir, interruptedId, "run.json"), JSON.stringify({
		id: interruptedId,
		workflowId: "wf-1",
		workflowName: "WF 1",
		server: "local",
		model: "test-model",
		repeats: 1,
		startedAt: "2026-11-28T11:00:00.000Z",
		state: {
			status: "running",
			folder: path.join(root, "runs", "verilog-eval-app", "t2"),
			judges: [{ id: "j1", name: "Judge" }],
			problems: [
				{ key: "prob_a", problem: "prob_a", attempt: 1, status: "done", verdicts: { j1: "PASS" }, seconds: 10 },
				{ key: "prob_b", problem: "prob_b", attempt: 1, status: "running", verdicts: {}, seconds: 0 },
				{ key: "prob_c", problem: "prob_c", attempt: 1, status: "waiting", verdicts: {}, seconds: 0 },
			],
		},
	}));

	const listRes = await call("/api/verilog-eval/runs");
	expect(listRes.status).toBe(200);
	const list = (await listRes.json()) as Array<{ id: string; status: string; doneCount: number; totalCount: number; passCount: number }>;
	expect(list.map((r) => ({ id: r.id, status: r.status, doneCount: r.doneCount, totalCount: r.totalCount, passCount: r.passCount }))).toEqual([
		{ id: interruptedId, status: "interrupted", doneCount: 1, totalCount: 3, passCount: 1 },
		{ id: finishedId, status: "done", doneCount: 1, totalCount: 1, passCount: 1 },
	]);

	const detailRes = await call(`/api/verilog-eval/runs/${interruptedId}`);
	expect(detailRes.status).toBe(200);
	const detail = (await detailRes.json()) as { state: { status: string; problems: Array<{ problem: string; status: string }> } };
	expect(detail.state.status).toBe("interrupted");
	expect(detail.state.problems).toHaveLength(3);

	expect((await call(`/api/verilog-eval/runs/${finishedId}`, "DELETE")).status).toBe(200);
	expect(await readdir(evalDir)).toEqual(["damaged-eval", interruptedId]);
});
