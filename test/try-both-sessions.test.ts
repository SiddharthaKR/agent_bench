import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Server } from "node:http";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createEngine } from "../src/engine.ts";
import { createAppServer } from "../src/server/http.ts";

let root: string;
let folder: string;
let server: Server;
let base: string;

beforeEach(async () => {
	root = await mkdtemp(path.join(tmpdir(), "try-both-session-"));
	folder = path.join(root, "project");
	await mkdir(folder);
	await writeFile(path.join(folder, "a.txt"), "hello");
	const dir = path.join(root, "agents", "helper");
	await mkdir(dir, { recursive: true });
	await writeFile(path.join(dir, "agent.json"), JSON.stringify({ name: "Helper", tools: [] }));
	await writeFile(path.join(dir, "prompt.md"), "Answer.");
	const servers = { one: { model: "test", baseUrl: "http://fake" }, two: { model: "test", baseUrl: "http://fake" } };
	await writeFile(path.join(root, "config.json"), JSON.stringify({ commands: {}, servers }));
	const engine = createEngine({ root, defaultFolder: folder, fetchFn: async () =>
		Response.json({ choices: [{ message: { content: "Reply" }, finish_reason: "stop" }] }) });
	server = createAppServer(engine, { runsDirs: [path.join(root, "runs")] });
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const address = server.address();
	if (!address || typeof address === "string") throw new Error("Missing address.");
	base = `http://127.0.0.1:${address.port}/api`;
});
afterEach(async () => {
	server.closeAllConnections();
	await new Promise<void>((resolve) => server.close(() => resolve()));
	await rm(root, { recursive: true, force: true });
});

const post = (route: string, body: unknown) => fetch(base + route, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const saved = async (id: string, name: string) => JSON.parse(await readFile(path.join(root, "runs", "sessions", id, name), "utf8"));

it("saves both sides like a chat and marks which one was kept", async () => {
	const start = await post("/try-both", { agent: "helper", folder, serverA: "one", serverB: "two", text: "go" });
	expect(start.status).toBe(200);
	const { id } = (await start.json()) as { id: string };
	let view: { done: boolean; eventsA: { type: string }[]; eventsB: { type: string }[]; sessionAId: string; sessionBId: string };
	// Waits on the route's own done flag: the Keep buttons stay disabled until it is true.
	const deadline = Date.now() + 20_000;
	for (;;) {
		view = (await (await fetch(`${base}/try-both/${id}`)).json()) as typeof view;
		if (view.done) break;
		if (Date.now() > deadline) throw new Error("try-both never reported done");
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
	expect(view.eventsA.some((e) => e.type === "agent") && view.eventsB.some((e) => e.type === "agent")).toBe(true);
	for (const sid of [view.sessionAId, view.sessionBId]) {
		expect((await saved(sid, "state.json")).events.some((e: { type: string }) => e.type === "agent")).toBe(true);
		expect((await saved(sid, "session.json")).tryBoth).toEqual({ run: id, side: sid === view.sessionAId ? "a" : "b" });
	}
	expect((await post(`/try-both/${id}/keep`, { choice: "b" })).status).toBe(200);
	expect((await saved(view.sessionAId, "session.json")).tryBoth.outcome).toBe("discarded");
	expect((await saved(view.sessionBId, "session.json")).tryBoth.outcome).toBe("kept");
});
