import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createEngine } from "../src/engine.ts";
import { createAppServer } from "../src/server/http.ts";
import type { SessionEvent } from "../src/shared/api.ts";

let root: string;
let folder: string;
let server: Server;
let base: string;
let modelCalls: { role: string; content: string }[][];
let replies: string[];

async function start() {
	const engine = createEngine({
		root,
		defaultFolder: folder,
		fetchFn: async (_url, init) => {
			modelCalls.push(JSON.parse(String(init?.body)).messages);
			const content = replies.shift() ?? "Done.";
			return Response.json({ choices: [{ message: { content }, finish_reason: "stop" }] });
		},
	});
	server = createAppServer(engine, { runsDirs: [path.join(root, "runs")] });
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const address = server.address();
	if (!address || typeof address === "string") throw new Error("Missing address.");
	base = `http://127.0.0.1:${address.port}/api/sessions`;
}

async function close() {
	if (!server) return;
	server.closeAllConnections();
	await new Promise<void>((resolve) => server.close(() => resolve()));
}

beforeEach(async () => {
	modelCalls = [];
	replies = [];
	root = await mkdtemp(path.join(tmpdir(), "session-continue-"));
	folder = path.join(root, "project");
	await mkdir(folder, { recursive: true });
	const dir = path.join(root, "agents", "helper");
	await mkdir(dir, { recursive: true });
	await writeFile(path.join(dir, "agent.json"), JSON.stringify({ name: "Helper", tools: [] }));
	await writeFile(path.join(dir, "prompt.md"), "Answer.");
	await writeFile(path.join(root, "config.json"), JSON.stringify({
		commands: {},
		servers: { local: { model: "test", baseUrl: "http://fake" } },
	}));
});

afterEach(async () => {
	await close();
	await rm(root, { recursive: true, force: true });
});

async function waitForIdle(id: string) {
	const res = await fetch(`${base}/${id}/events`);
	const reader = res.body!.getReader();
	const decoder = new TextDecoder();
	let buf = "";
	let worked = false;
	while (true) {
		const { value, done } = await reader.read();
		if (done) break;
		buf += decoder.decode(value, { stream: true });
		for (const line of buf.split("\n")) {
			if (!line.startsWith("data:")) continue;
			const ev = JSON.parse(line.slice(5).trim()) as SessionEvent;
			if (ev.type === "status" && ev.state !== "idle") worked = true;
			if (ev.type === "status" && worked && ev.state === "idle") {
				await reader.cancel();
				return;
			}
		}
		buf = buf.slice(buf.lastIndexOf("\n") + 1);
	}
}

it("summarizes a session, caches by updatedAt, and continueFrom injects summary into new session", async () => {
	replies = [
		"Fixed counter.v.",
		"<think>Summarizing</think>What was asked: fix counter.\nWhat was decided: 8-bit width.\nWhich files changed: counter.v.\nFinal result: fixed.",
		"Continuing now.",
	];
	await start();

	const createRes = await fetch(base, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ agent: "helper", folder, server: "local", askFirst: false }),
	});
	const { id } = (await createRes.json()) as { id: string };
	await fetch(`${base}/${id}/message`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ text: "Fix the counter" }),
	});
	await waitForIdle(id);

	// 1. Summary route calls model once and caches by updatedAt.
	const sumRes1 = await fetch(`${base}/${id}/summary`);
	expect(sumRes1.status).toBe(200);
	const sum1 = (await sumRes1.json()) as { summary: string };
	expect(sum1.summary).toContain("8-bit width");
	expect(sum1.summary).not.toContain("<think>");
	const callsAfterFirstSummary = modelCalls.length;

	// Second call reuses cache without calling model.
	const sumRes2 = await fetch(`${base}/${id}/summary`);
	expect(sumRes2.status).toBe(200);
	expect(await sumRes2.json()).toEqual(sum1);
	expect(modelCalls.length).toBe(callsAfterFirstSummary);

	// Cached file exists in session folder with updatedAt.
	const cached = JSON.parse(await readFile(path.join(root, "runs", "sessions", id, "summary.json"), "utf8")) as { updatedAt: string; summary: string };
	expect(cached.summary).toBe(sum1.summary);

	// 2. Continue from session creates a new session titled "<old title> (cont.)"
	const contRes = await fetch(base, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ agent: "helper", folder, server: "local", askFirst: false, continueFrom: id }),
	});
	expect(contRes.status).toBe(200);
	const { id: contId } = (await contRes.json()) as { id: string };

	const contInfo = await (await fetch(`${base}/${contId}`)).json() as { title: string };
	expect(contInfo.title).toBe("Fix the counter (cont.)");

	// New session has initial note with summary folded under it.
	const state = JSON.parse(await readFile(path.join(root, "runs", "sessions", contId, "state.json"), "utf8")) as { events: SessionEvent[] };
	expect(state.events[0]).toMatchObject({
		type: "note",
		text: "Continuing from Fix the counter",
		details: sum1.summary,
	});

	// New session's system prompt includes "## Earlier session: Fix the counter" + summary.
	await fetch(`${base}/${contId}/message`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ text: "Now add reset" }),
	});
	await waitForIdle(contId);
	const lastSys = modelCalls.at(-1)!.find((m) => m.role === "system")?.content ?? "";
	expect(lastSys).toContain("## Earlier session: Fix the counter");
	expect(lastSys).toContain(sum1.summary);
});
