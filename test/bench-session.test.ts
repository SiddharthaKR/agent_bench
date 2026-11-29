import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Server } from "node:http";
import { afterEach, beforeEach, expect, it } from "vitest";
import { api, followEvents } from "../src/bench/transport.ts";
import { makeStyle, renderEvent, type RenderState } from "../src/bench/render.ts";
import { createEngine } from "../src/engine.ts";
import { createAppServer } from "../src/server/http.ts";
import type { SessionEvent } from "../src/shared/api.ts";

let root: string;
let folder: string;
let server: Server;
let base: string;
let prompts: string[];
beforeEach(async () => {
	root = await mkdtemp(path.join(tmpdir(), "bench with space-"));
	folder = path.join(root, "project");
	await mkdir(folder);
	const dir = path.join(root, "agents", "helper");
	await mkdir(dir, { recursive: true });
	await writeFile(path.join(dir, "agent.json"), JSON.stringify({ name: "Helper", tools: [] }));
	await writeFile(path.join(dir, "prompt.md"), "Answer.");
	await writeFile(path.join(root, "config.json"), JSON.stringify({ commands: {}, servers: { local: { model: "test", baseUrl: "http://fake" } } }));
	prompts = [];
	const engine = createEngine({ root, defaultFolder: folder, fetchFn: async (_url, init) => {
		prompts.push(String(JSON.parse(String(init?.body)).messages.at(-1).content));
		return Response.json({ choices: [{ message: { content: "Saved reply" }, finish_reason: "stop" }] });
	} });
	server = createAppServer(engine, { runsDirs: [path.join(root, "runs")] });
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterEach(async () => {
	server.closeAllConnections();
	await new Promise<void>((resolve) => server.close(() => resolve()));
	await rm(root, { recursive: true, force: true });
});

/** Follow a session like the terminal does and resolve once it has gone idle after `want` agent replies in all. */
async function converse(id: string, want: number, send?: string): Promise<SessionEvent[]> {
	const events: SessionEvent[] = [];
	const controller = new AbortController();
	const done = new Promise<void>((resolve) => {
		let replies = 0;
		void followEvents(base, id, (event) => {
			events.push(event);
			if (event.type === "agent") replies++;
			if ((send === undefined || (event.type === "status" && event.state === "idle")) && replies >= want) resolve();
		}, controller.signal).catch(() => undefined);
	});
	if (send !== undefined) await api(base).send(id, send);
	await done;
	controller.abort();
	return events;
}

it("a terminal session is saved, listed for the app, and continued with its history", async () => {
	const bench = api(base);
	const { id } = await bench.create({ agent: "helper", folder, server: "local", askFirst: true, mode: "plan" });
	expect(prompts).toEqual([]); // creating a session asks the model nothing
	const first = await converse(id, 1, "first question"); 
	const state: RenderState = { sent: ["first question"] };
	const lines = first.flatMap((event) => renderEvent(event, state, makeStyle(false)));
	expect(lines.filter((line) => line === "Saved reply")).toHaveLength(1);
	expect(lines.some((line) => line.includes("first question"))).toBe(false);

	// What the app's session list shows afterwards.
	const listed = await (await fetch(`${base}/api/sessions?folder=${encodeURIComponent(folder)}`)).json() as { id: string; title: string; mode: string }[];
	expect(listed.map((info) => [info.id, info.title, info.mode])).toEqual([[id, "first question", "plan"]]);
	expect((await bench.list(folder)).map((info) => info.id)).toEqual([id]);

	// Continue: opening replays the saved events and the model sees the earlier turn.
	expect((await bench.open(id)).mode).toBe("plan");
	await converse(id, 2, "next question");
	expect(prompts.at(-1)).toBe("next question");
	const replay = await converse(id, 2);
	expect(replay.filter((event) => event.type === "user").map((event) => (event as { text: string }).text)).toEqual(["first question", "next question"]);
});

it("continues in bench a session that was started through the app's API", async () => {
	const response = await fetch(`${base}/api/sessions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ agent: "helper", server: "local", folder, askFirst: false }) });
	const { id } = await response.json() as { id: string };
	await fetch(`${base}/api/sessions/${id}/message`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "from the app" }) });
	await converse(id, 1); // wait for the app-side turn to finish
	const bench = api(base);
	const [saved] = await bench.list(folder);
	expect(saved!.id).toBe(id);
	expect((await bench.open(id)).askFirst).toBe(false);
	const events = await converse(id, 2, "from the terminal");
	expect(events.filter((event) => event.type === "user")).toHaveLength(2);
	expect(events.filter((event) => event.type === "agent")).toHaveLength(2);
});

it("stops a turn and refuses an unknown session with a clear message", async () => {
	const bench = api(base);
	await expect(bench.open("nope")).rejects.toThrow(/No such session/);
	const { id } = await bench.create({ agent: "helper", folder, server: "local", askFirst: true, mode: "act" });
	await expect(bench.stop(id)).resolves.toBeDefined();
});
