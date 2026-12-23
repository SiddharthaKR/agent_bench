import { expect, it, vi } from "vitest";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import * as checkpoints from "../src/checkpoints.ts";
import { createSession } from "../src/session.ts";

it.each([false, true])("preserves late-message ordering and stop during checkpoint finalization (stop=%s)", async stop => {
	const root = await mkdtemp(path.join(os.tmpdir(), "rel2-finalize-"));
	const dir = path.join(root, "agent"); await mkdir(dir);
	await writeFile(path.join(dir, "agent.json"), JSON.stringify({ name: "fixture", tools: [] }));
	await writeFile(path.join(dir, "prompt.md"), "Answer briefly.");
	let release!: () => void, began!: () => void;
	const gate = new Promise<void>(r => { release = r; });
	const entered = new Promise<void>(r => { began = r; });
	const original = checkpoints.finalizeTurnCheckpoint;
	const spy = vi.spyOn(checkpoints, "finalizeTurnCheckpoint").mockImplementationOnce(async (...args) => { began(); await gate; return original(...args); });
	let calls = 0;
	const session = await createSession({ id: "race", agentDir: dir, workspace: root, runsDir: path.join(root, "runs"), server: { baseUrl: "http://fake", model: "fixture" }, commands: { compile: [], simulate: [] }, askFirst: false,
		fetchFn: async () => { calls++; return Response.json({ choices: [{ message: { content: "Done." }, finish_reason: "stop" }] }); } });
	try {
		const done = new Promise<void>(resolve => session.subscribe(event => { if (event.type === "status" && event.state === "idle" && calls === (stop ? 1 : 3)) resolve(); }));
		session.send("first"); await entered;
		session.send("second"); session.send("third"); if (stop) session.stop(); release();
		await done;
		expect(calls).toBe(stop ? 1 : 3);
		expect(spy.mock.calls.map(args => args[1])).toEqual(stop ? [1] : [1, 2, 3]);
		expect((await session.listCheckpoints!()).map(c => c.turn)).toEqual(stop ? [1] : [1, 2, 3]);
	} finally { release(); await session.close(); spy.mockRestore(); await rm(root, { recursive: true, force: true }); }
}, 5000);

it("refreshes restored job progress instead of retaining a saved success for a failed job", async () => {
	const root = await mkdtemp(path.join(os.tmpdir(), "rel2-progress-"));
	const dir = path.join(root, "agent"); await mkdir(dir);
	await writeFile(path.join(dir, "agent.json"), JSON.stringify({ name: "fixture", tools: [] }));
	await writeFile(path.join(dir, "prompt.md"), "Answer briefly.");
	const jobDir = path.join(root, "runs/vivado_build/top/attempts/1"); await mkdir(jobDir, { recursive: true });
	await writeFile(path.join(jobDir, "job.json"), JSON.stringify({ id: "top-1", top: "top", attempt: 1, target: "impl", stage: "route", state: "failed", pid: null, startedAt: "a", endedAt: "b", dir: "runs/vivado_build/top/attempts/1" }));
	const session = await createSession({ id: "progress", agentDir: dir, workspace: root, runsDir: path.join(root, "sessions"), server: { baseUrl: "http://fake", model: "fixture" }, commands: { compile: [], simulate: [] }, askFirst: false });
	try {
		session.restore({ events: [
			{ type: "step", id: "origin", turn: 1, tool: "vivado_build", target: "top", status: "ok", thinking: "", call: "background: true", result: "Started background job top-1", buildEvidence: { jobId: "top-1", attempt: 1, top: "top", part: "fixture", stage: "impl", status: "pending", inputs: ["top.v"], inputHashes: { "top.v": "original-revision" }, reasons: [] } },
			{ type: "note", id: "vivado-job:top-1", turn: 1, text: "Vivado top-1: succeeded · verification passed", tone: "info" },
		], messages: [], counter: 1, turn: 3 });
		for (let i = 0; i < 30 && !session.events.some(e => e.type === "note" && e.text.includes("verification failed")); i++) await new Promise(r => setTimeout(r, 10));
		expect(session.events.find(e => e.type === "note" && e.id === "vivado-job:top-1")).toMatchObject({ text: expect.stringContaining("verification failed") });
		expect(session.events.find(e => e.type === "note" && e.id === "vivado-job:top-1")?.turn).toBe(1);
		expect(session.events.find(e => e.type === "step" && e.id === "origin")).toMatchObject({ turn: 1, buildEvidence: { jobId: "top-1", attempt: 1, inputHashes: { "top.v": "original-revision" } } });
	} finally { session.close(); await rm(root, { recursive: true, force: true }); }
});
