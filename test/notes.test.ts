import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createEngine } from "../src/engine.ts";
import { appendNote } from "../src/notes.ts";
import { createAppServer } from "../src/server/http.ts";
import { createSession } from "../src/session.ts";
import type { SessionEvent } from "../src/shared/api.ts";

let root: string;
let folder: string;
let server: Server;
let base: string;
let modelReplies: string[];

async function startServer() {
	const engine = createEngine({
		root,
		defaultFolder: folder,
		fetchFn: async () => {
			const content = modelReplies.shift() ?? "- Decided on 8-bit width.";
			return Response.json({
				choices: [{ message: { content }, finish_reason: "stop" }],
			});
		},
	});
	server = createAppServer(engine, { runsDirs: [path.join(root, "runs")] });
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const address = server.address();
	if (!address || typeof address === "string") throw new Error("Missing address.");
	base = `http://127.0.0.1:${address.port}`;
}

async function closeServer() {
	if (!server) return;
	server.closeAllConnections();
	await new Promise<void>((resolve) => server.close(() => resolve()));
}

beforeEach(async () => {
	modelReplies = [];
	root = await mkdtemp(path.join(tmpdir(), "notes-routes-"));
	folder = path.join(root, "project");
	await mkdir(folder, { recursive: true });
	const agentDir = path.join(root, "agents", "helper");
	await mkdir(agentDir, { recursive: true });
	await writeFile(path.join(agentDir, "agent.json"), JSON.stringify({ name: "Helper", tools: [] }));
	await writeFile(path.join(agentDir, "prompt.md"), "You are a helper.");
	await writeFile(path.join(root, "config.json"), JSON.stringify({
		commands: {},
		servers: { local: { model: "test", baseUrl: "http://fake" } },
	}));
});

afterEach(async () => {
	await closeServer();
	await rm(root, { recursive: true, force: true });
});

describe("appendNote", () => {
	it("creates a dated section when existing notes are empty and appends with blank line when non-empty", () => {
		expect(appendNote("", "- Fixed clock divider.", "2026-11-29")).toBe("## 2026-11-29\n- Fixed clock divider.\n");
		expect(appendNote("## 2026-11-28\n- Initial setup.\n", "- Fixed clock divider.", "2026-11-29"))
			.toBe("## 2026-11-28\n- Initial setup.\n\n## 2026-11-29\n- Fixed clock divider.\n");
	});
});

describe("notes routes", () => {
	it("GET /api/notes returns empty string when missing and contents when present", async () => {
		await startServer();
		const emptyRes = await fetch(`${base}/api/notes?folder=${encodeURIComponent(folder)}`);
		expect(emptyRes.status).toBe(200);
		expect(await emptyRes.json()).toEqual({ text: "" });

		await mkdir(path.join(folder, ".agentbench"), { recursive: true });
		await writeFile(path.join(folder, ".agentbench", "NOTES.md"), "Saved note", "utf8");
		const res = await fetch(`${base}/api/notes?folder=${encodeURIComponent(folder)}`);
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ text: "Saved note" });
	});

	it("PUT /api/notes writes NOTES.md and refuses over limit with 400", async () => {
		await startServer();
		const tooBig = await fetch(`${base}/api/notes`, {
			method: "PUT",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ folder, text: "a".repeat(11), limit: 10 }),
		});
		expect(tooBig.status).toBe(400);

		const ok = await fetch(`${base}/api/notes`, {
			method: "PUT",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ folder, text: "Short note", limit: 10 }),
		});
		expect(ok.status).toBe(200);
		expect(await readFile(path.join(folder, ".agentbench", "NOTES.md"), "utf8")).toBe("Short note");
	});

	it("POST /api/notes/archive moves NOTES.md without overwriting and archived notes are not loaded", async () => {
		await startServer();
		await mkdir(path.join(folder, ".agentbench"), { recursive: true });
		await writeFile(path.join(folder, ".agentbench", "NOTES.md"), "First batch", "utf8");

		const res1 = await fetch(`${base}/api/notes/archive`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ folder }),
		});
		expect(res1.status).toBe(200);
		const body1 = (await res1.json()) as { path: string };
		expect(body1.path).toMatch(/^\.agentbench\/notes-archive\/\d{4}-\d{2}-\d{2}-\d{6}\.md$/);

		// Write another NOTES.md and archive again (may land in the same second, must not overwrite).
		await writeFile(path.join(folder, ".agentbench", "NOTES.md"), "Second batch", "utf8");
		const res2 = await fetch(`${base}/api/notes/archive`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ folder }),
		});
		expect(res2.status).toBe(200);
		const body2 = (await res2.json()) as { path: string };
		expect(body2.path).not.toBe(body1.path);

		const archiveFiles = await readdir(path.join(folder, ".agentbench", "notes-archive"));
		expect(archiveFiles.length).toBe(2);
		expect(await readFile(path.join(folder, body1.path), "utf8")).toBe("First batch");
		expect(await readFile(path.join(folder, body2.path), "utf8")).toBe("Second batch");

		// Archived notes must not be loaded into a new session.
		const prompts: { role: string; content: string }[][] = [];
		const session = await createSession({
			id: "archive-check",
			agentDir: path.join(root, "agents", "helper"),
			workspace: folder,
			server: { baseUrl: "http://fake/v1", model: "fake" },
			commands: { compile: [], simulate: [] },
			runsDir: path.join(root, "runs"),
			askFirst: false,
			fetchFn: (async (_u: unknown, init?: { body?: unknown }) => {
				prompts.push(JSON.parse(String(init?.body)).messages);
				return Response.json({ choices: [{ message: { content: "Done." }, finish_reason: "stop" }] });
			}) as unknown as typeof fetch,
		});
		const done = new Promise<void>((resolve) => {
			let worked = false;
			const off = session.subscribe((e: SessionEvent) => {
				if (e.type === "status" && e.state !== "idle") worked = true;
				if (e.type === "status" && worked && e.state === "idle") { off(); resolve(); }
			});
		});
		session.send("Hi");
		await done;
		const sys = prompts[0]!.find((m) => m.role === "system")?.content ?? "";
		expect(sys).not.toContain("First batch");
		expect(sys).not.toContain("Second batch");
		expect(sys).not.toContain("## Project notes");
	});

	it("POST /api/notes/draft calls the model using readReply and strips leading think blocks", async () => {
		modelReplies.push("<think>Let me summarize the fix.</think>\n- Fixed `alu.v:42` overflow flag.\n- Verified with `vvp`.");
		await startServer();
		const res = await fetch(`${base}/api/notes/draft`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ folder, server: "local", source: "We fixed overflow in alu.v line 42 and vvp passed." }),
		});
		expect(res.status).toBe(200);
		const data = (await res.json()) as { draft: string };
		expect(data.draft).not.toContain("<think>");
		expect(data.draft).toContain("alu.v:42");
	});
});
