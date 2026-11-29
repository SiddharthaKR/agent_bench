import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Server } from "node:http";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createEngine } from "../src/engine.ts";
import { createAppServer } from "../src/server/http.ts";
import type { Session } from "../src/shared/engine.ts";

let root: string;
let folder: string;
let server: Server;
let base: string;
let live: Session[];
let prompts: { role: string; content: string }[][];
let waitForReply: Promise<void> | undefined;
async function start() {
	const engine = createEngine({ root, defaultFolder: folder, fetchFn: async (_url, init) => {
		prompts.push(JSON.parse(String(init?.body)).messages);
		await waitForReply;
		return Response.json({ choices: [{ message: { content: "Saved reply" }, finish_reason: "stop" }] });
	} });
	server = createAppServer({ ...engine, async createSession(request) {
		const session = await engine.createSession(request);
		live.push(session);
		return session;
	} }, { runsDirs: [path.join(root, "runs")] });
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const address = server.address();
	if (!address || typeof address === "string") throw new Error("Missing address.");
	base = `http://127.0.0.1:${address.port}/api/sessions`;
}
async function close() {
	server.closeAllConnections();
	await new Promise<void>((resolve) => server.close(() => resolve()));
}
beforeEach(async () => {
	root = await mkdtemp(path.join(tmpdir(), "saved-session-"));
	folder = path.join(root, "project");
	await mkdir(folder);
	const dir = path.join(root, "agents", "helper");
	await mkdir(dir, { recursive: true });
	await writeFile(path.join(dir, "agent.json"), JSON.stringify({ name: "Helper", tools: [] }));
	await writeFile(path.join(dir, "prompt.md"), "Answer.");
	await writeFile(path.join(root, "config.json"), JSON.stringify({ commands: {}, servers: { local: { model: "test", baseUrl: "http://fake" } } }));
	live = [];
	prompts = [];
	waitForReply = undefined;
	await start();
});
afterEach(async () => {
	await close();
	await rm(root, { recursive: true, force: true });
});
function call(route: string, method = "GET", body?: unknown) {
	return fetch(base + route, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
}
async function create(project = folder): Promise<string> {
	const response = await call("", "POST", { agent: "helper", server: "local", folder: project, askFirst: true });
	expect(response.status).toBe(200);
	return ((await response.json()) as { id: string }).id;
}
const list = async () => (await call("?" + new URLSearchParams({ folder }))).json();
async function send(id: string, message: string) {
	const session = live.at(-1)!;
	const done = new Promise<void>((resolve) => {
		const off = session.subscribe((event) => {
			if (event.type === "status" && event.state === "idle") { off(); resolve(); }
		});
	});
	expect((await call(`/${id}/message`, "POST", { text: message })).status).toBe(200);
	await done;
}
it("reopens identical events and continues the saved model history after restart", async () => {
	const id = await create();
	await send(id, "first question");
	const original = structuredClone(live[0]!.events);
	await close();
	await start();
	expect((await call("/" + id)).status).toBe(200);
	expect(live.at(-1)!.events).toEqual(original);
	await send(id, "next question");
	expect(prompts[1]!.slice(-3).map((message) => message.content)).toEqual(["first question", "Saved reply", "next question"]);
	expect(live.at(-1)!.events.filter((event) => event.type === "user")).toHaveLength(2);
});
it("retains the user message if the server restarts during a reply", async () => {
	const id = await create();
	let release!: () => void;
	waitForReply = new Promise<void>((resolve) => { release = resolve; });
	try {
		expect((await call("/" + id + "/message", "POST", { text: "Remember this" })).status).toBe(200);
		await expect.poll(() => prompts.length).toBe(1);
		await close();
		await start();
		expect((await call("/" + id)).status).toBe(200);
		waitForReply = undefined;
		await send(id, "Continue");
		expect(prompts[1]!.at(-1)!.content).toContain("Remember this");
	} finally {
		release();
		await expect.poll(() => live[0]!.events.find((event) => event.type === "status")?.state).toBe("idle");
	}
});
it("reuses a live session on open", async () => {
	const id = await create();
	expect((await call("/" + id)).status).toBe(200);
	expect(live).toHaveLength(1);
});
it("keeps the YOLO opt-in scoped to one session across server restart", async () => {
	const enabled = await create();
	const regular = await create();
	expect((await call(`/${enabled}/yolo`, "POST", { yolo: "true" })).status).toBe(400);
	expect((await call(`/${enabled}/yolo`, "POST", { yolo: true })).status).toBe(200);
	await close();
	await start();
	expect(await (await call(`/${enabled}`)).json()).toMatchObject({ id: enabled, yolo: true });
	expect(await (await call(`/${regular}`)).json()).not.toHaveProperty("yolo");
	expect((await call(`/${enabled}/yolo`, "POST", { yolo: false })).status).toBe(200);
	expect(await (await call(`/${enabled}`)).json()).toMatchObject({ id: enabled, yolo: false });
});
it("lists only the folder newest first and titles from the first 60 characters", async () => {
	const first = await create();
	await send(first, "x".repeat(80));
	await send(first, "later");
	const second = await create();
	await create(root);
	expect(await list()).toMatchObject([{ id: second }, { id: first, title: "x".repeat(60) }]);
});
it("still lists good sessions when one saved folder is damaged", async () => {
	const id = await create();
	await mkdir(path.join(root, "runs", "sessions", "half-written"));
	await writeFile(path.join(root, "runs", "sessions", "broken.json"), "not a folder");
	const response = await call("?" + new URLSearchParams({ folder }));
	expect(response.status).toBe(200);
	expect(await response.json()).toMatchObject([{ id }]);
});
it("keeps a renamed title across messages and restart", async () => {
	const id = await create();
	expect((await call("/" + id, "PUT", { title: "Review" })).status).toBe(200);
	await send(id, "Hello");
	await close();
	await start();
	expect(await list()).toMatchObject([{ id, title: "Review" }]);
});
it("deletes only the selected session directory", async () => {
	const first = await create();
	const second = await create();
	await writeFile(path.join(folder, "keep"), "project");
	expect((await call("/" + first, "DELETE")).status).toBe(200);
	expect(await readdir(path.join(root, "runs", "sessions"))).toEqual([second]);
	expect(await readFile(path.join(folder, "keep"), "utf8")).toBe("project");
	expect((await call("/" + first)).status).toBe(404);
});
it("explains an unknown saved session id", async () => {
	const response = await call("/absent");
	expect(response.status).toBe(404);
	expect(await response.json()).toEqual({ error: "No such session." });
});
