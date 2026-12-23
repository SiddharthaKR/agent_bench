import { expect, it, vi } from "vitest";
import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import * as checkpoints from "../src/checkpoints.ts";
import { createSession, type ResumableSession } from "../src/session.ts";

function idle(session: ResumableSession) {
	return new Promise<void>(resolve => session.subscribe(e => { if (e.type === "status" && e.state === "idle") resolve(); }));
}

it.each(["inference", "finalization"])("Stop removes all undispatched messages through snapshot, same-session resume and restart (%s)", async gateAt => {
	const root = await mkdtemp(path.join(os.tmpdir(), "stop-persistence-"));
	const agentDir = path.join(root, "agent"); await mkdir(agentDir);
	await writeFile(path.join(agentDir, "agent.json"), JSON.stringify({ name: "fixture", tools: [] }));
	await writeFile(path.join(agentDir, "prompt.md"), "Answer briefly.");
	let entered!: () => void, release!: () => void;
	const began = new Promise<void>(r => { entered = r; });
	const blocked = new Promise<void>(r => { release = r; });
	const original = checkpoints.finalizeTurnCheckpoint;
	const spy = gateAt === "finalization" ? vi.spyOn(checkpoints, "finalizeTurnCheckpoint").mockImplementationOnce(async (...args) => { entered(); await blocked; return original(...args); }) : undefined;
	const requests: string[] = [];
	const options = { id: "stopped", agentDir, workspace: root, runsDir: path.join(root, "runs"), server: { baseUrl: "http://fake", model: "fixture" }, commands: { compile: [], simulate: [] }, askFirst: false,
		fetchFn: async (_url: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
			requests.push(String(init?.body));
			if (requests.length === 1 && gateAt === "inference") { entered(); await blocked; }
			return Response.json({ choices: [{ message: { content: "Done." }, finish_reason: "stop" }] });
		} };
	const session = await createSession(options);
	let reopened: ResumableSession | undefined;
	try {
		session.send("first"); await began;
		for (const text of ["pending-A", "pending-B", "pending-A"]) session.send(text);
		const stopped = idle(session); session.stop();
		const immediate = JSON.parse(JSON.stringify(session.snapshot()));
		release(); await stopped;
		for (const snapshot of [immediate, session.snapshot()]) {
			expect(JSON.stringify(snapshot.messages)).not.toMatch(/pending-[AB]/);
			const pending = snapshot.events.filter((e: { type: string; text?: string }) => e.type === "user" && /^pending-/.test(e.text ?? ""));
			expect(pending).toHaveLength(3);
			for (const e of pending) expect(e).toMatchObject({ cancelled: true });
			expect(snapshot.events.filter((e: { type: string; text?: string }) => e.type === "note" && /queued request.*cancelled/i.test(e.text ?? ""))).toHaveLength(3);
		}
		expect((await session.listCheckpoints!()).map(c => c.turn)).toEqual([1]);
		await writeFile(path.join(root, "immediate.json"), JSON.stringify(immediate));
		let done = idle(session); session.send("resume-same-session"); await done;
		expect(requests.at(-1)).not.toMatch(/pending-[AB]/);
		await writeFile(path.join(root, "snapshot.json"), JSON.stringify(session.snapshot()));
		// A restored conversation may reuse turn numbers. Cancellation belongs to
		// message identity, so newly dispatched requests must still run.
		await session.restoreCheckpoint!(1, "both");
		const beforeReuse = requests.length;
		for (const text of ["fresh-turn-1", "fresh-turn-2"]) { done = idle(session); session.send(text); await done; }
		expect(requests.length).toBe(beforeReuse + 2);
		await session.close();
		for (const saved of ["immediate", "snapshot"]) {
			reopened = await createSession({ ...options, id: `reopened-${saved}` });
			reopened.restore(JSON.parse(await readFile(path.join(root, `${saved}.json`), "utf8")));
			done = idle(reopened); reopened.send("resume-after-restart"); await done;
			expect(requests.at(-1)).not.toMatch(/pending-[AB]/);
			expect(JSON.stringify(reopened.snapshot().messages)).not.toMatch(/pending-[AB]/);
			expect(reopened.events.filter(e => e.type === "user" && /^pending-/.test(e.text))).toHaveLength(3);
			reopened.close(); reopened = undefined;
		}
	} finally { release(); await session.close(); reopened?.close(); spy?.mockRestore(); await rm(root, { recursive: true, force: true }); }
}, 10000);

it("Stop before initial dispatch prevents inference and persistence of that undispatched request", async () => {
	const root = await mkdtemp(path.join(os.tmpdir(), "stop-before-dispatch-"));
	const agentDir = path.join(root, "agent"); await mkdir(agentDir);
	await writeFile(path.join(agentDir, "agent.json"), JSON.stringify({ name: "fixture", tools: [] }));
	await writeFile(path.join(agentDir, "prompt.md"), "Answer briefly.");
	let calls = 0;
	const session = await createSession({ id: "early", agentDir, workspace: root, runsDir: path.join(root, "runs"), server: { baseUrl: "http://fake", model: "fixture" }, commands: { compile: [], simulate: [] }, askFirst: false,
		fetchFn: async () => { calls++; return Response.json({ choices: [{ message: { content: "Done." }, finish_reason: "stop" }] }); } });
	try {
		const done = idle(session); session.send("cancel-before-dispatch"); session.stop(); await done;
		expect(calls).toBe(0);
		expect(session.snapshot().messages.filter(m => m.role !== "system")).toEqual([]);
		expect(JSON.stringify(session.snapshot().messages)).not.toContain("cancel-before-dispatch");
		expect(session.events.find(e => e.type === "user")).toMatchObject({ cancelled: true });
		expect(await session.listCheckpoints!()).toEqual([]);
	} finally { await session.close(); await rm(root, { recursive: true, force: true }); }
}, 10000);
