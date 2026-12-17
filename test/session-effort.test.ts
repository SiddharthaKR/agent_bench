import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createAppServer } from "../src/server/http.ts";
import { createSession, type ResumableSession } from "../src/session.ts";
import type { ReasoningEffort, SessionEvent } from "../src/shared/api.ts";
import type { Engine } from "../src/shared/engine.ts";

let root: string;
beforeEach(async () => {
	root = await mkdtemp(path.join(os.tmpdir(), "agentbench-effort-"));
	await mkdir(path.join(root, "agents", "a"), { recursive: true });
	await mkdir(path.join(root, "work"), { recursive: true });
	await writeFile(path.join(root, "agents", "a", "agent.json"), JSON.stringify({ name: "A", tools: ["read_file"] }));
	await writeFile(path.join(root, "agents", "a", "prompt.md"), "You help.\n");
});
afterEach(() => rm(root, { recursive: true, force: true }));

/** Send one message per entry of `steps`, applying the effort change first; return each request body. */
async function bodies(extra: Record<string, unknown> | undefined, effort: ReasoningEffort | undefined, steps: (ReasoningEffort | undefined | "keep")[]) {
	const seen: Record<string, unknown>[] = [];
	const fetchFn = (async (_url: unknown, init: RequestInit) => {
		seen.push(JSON.parse(String(init.body)));
		return new Response(JSON.stringify({ choices: [{ message: { content: "ok" }, finish_reason: "stop" }], usage: { prompt_tokens: 5, completion_tokens: 1 } }), { status: 200, headers: { "content-type": "application/json" } });
	}) as unknown as typeof fetch;
	const session = await createSession({
		id: "e", agentDir: path.join(root, "agents", "a"), workspace: path.join(root, "work"),
		server: { baseUrl: "http://fake/v1", model: "fake", ...(extra ? { extra } : {}) }, commands: { compile: [], simulate: [] },
		runsDir: path.join(root, "runs"), askFirst: false, ...(effort ? { effort } : {}), exec: async () => ({ code: 0, stdout: "", stderr: "", timedOut: false, notFound: false }), fetchFn,
	}) as ResumableSession;
	for (const step of steps) {
		if (step !== "keep") session.setEffort?.(step);
		const idle = new Promise<void>((resolve) => { const off = session.subscribe((e: SessionEvent) => { if (e.type === "status" && e.state === "idle") { off(); resolve(); } }); });
		session.send("hi");
		await idle;
	}
	return seen;
}

it("sends the session effort, falls back to the server config on Default, and sends nothing without either", async () => {
	const seen = await bodies({ reasoning_effort: "high" }, undefined, ["keep", "xhigh", "low", undefined]);
	expect(seen.map((b) => b.reasoning_effort)).toEqual(["high", "xhigh", "low", "high"]);
	expect((await bodies({ reasoning_effort: "high" }, "medium", ["keep"]))[0]!.reasoning_effort).toBe("medium");
	expect("reasoning_effort" in (await bodies(undefined, undefined, ["keep"]))[0]!).toBe(false);
});

it("validates and persists the effort override over HTTP", async () => {
	const created: unknown[] = [];
	const set: unknown[] = [];
	const engine = {
		config: async () => ({ agents: [], servers: [], defaultFolder: process.cwd() }),
		createSession: async (req: unknown) => { created.push(req); return { id: "s1", events: [], subscribe: () => () => {}, send: async () => {}, answer: () => false, stop: () => {}, resolve: () => true, setAskFirst: () => {}, setEffort: (e: unknown) => { set.push(e); } }; },
	} as unknown as Engine;
	const server = createAppServer(engine);
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	const post = (url: string, body: unknown) => fetch(base + url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
	try {
		const common = { agent: "a", folder: process.cwd(), server: "local", askFirst: false };
		expect((await post("/api/sessions", { ...common, effort: "extreme" })).status).toBe(400);
		expect((await post("/api/sessions", { ...common, effort: "xhigh" })).status).toBe(200);
		expect((created[0] as { effort: string }).effort).toBe("xhigh");
		expect((await post("/api/sessions/s1/effort", { effort: "bogus" })).status).toBe(400);
		expect((await post("/api/sessions/s1/effort", { effort: "low" })).status).toBe(200);
		expect((await post("/api/sessions/s1/effort", { effort: null })).status).toBe(200);
		expect(set).toEqual(["low", undefined]);
		const saved = (await (await fetch(`${base}/api/sessions?folder=${encodeURIComponent(process.cwd())}`)).json()) as { effort?: string }[];
		expect(saved[0]?.effort).toBeUndefined();
	} finally {
		await new Promise<void>((resolve) => server.close(() => resolve()));
	}
});
