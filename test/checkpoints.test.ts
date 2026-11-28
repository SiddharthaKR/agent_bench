import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import type { Server } from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createEngine } from "../src/engine.ts";
import { createAppServer } from "../src/server/http.ts";
import type { Session } from "../src/shared/engine.ts";

let root: string;
let workspace: string;
let server: Server;
let base: string;
let live: Session[];
let replies: string[];
let waitForReply: Promise<void> | undefined;

async function start() {
	let idx = 0;
	const engine = createEngine({
		root,
		defaultFolder: workspace,
		fetchFn: async () => {
			const content = replies[idx++] ?? "Done.";
			await waitForReply;
			return Response.json({
				choices: [{ message: { content }, finish_reason: "stop" }],
				usage: { prompt_tokens: 20, completion_tokens: 5 },
			});
		},
	});
	server = createAppServer({
		...engine,
		async createSession(request) {
			const session = await engine.createSession(request);
			live.push(session);
			return session;
		},
	}, { runsDirs: [path.join(root, "runs")] });
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const address = server.address();
	if (!address || typeof address === "string") throw new Error("Missing server address.");
	base = `http://127.0.0.1:${address.port}/api/sessions`;
}

async function close() {
	server.closeAllConnections();
	await new Promise<void>((resolve) => server.close(() => resolve()));
}

beforeEach(async () => {
	root = await mkdtemp(path.join(os.tmpdir(), "checkpoints-test-"));
	workspace = path.join(root, "project");
	await mkdir(workspace, { recursive: true });
	const dir = path.join(root, "agents", "coder");
	await mkdir(dir, { recursive: true });
	await writeFile(path.join(dir, "agent.json"), JSON.stringify({ name: "Coder", tools: ["read_file", "write_file", "replace_lines"] }));
	await writeFile(path.join(dir, "prompt.md"), "Edit files.");
	await writeFile(path.join(root, "config.json"), JSON.stringify({ commands: {}, servers: { local: { model: "test", baseUrl: "http://fake" } } }));
	live = [];
	replies = [];
	waitForReply = undefined;
	await start();
});

afterEach(async () => {
	await close();
	await rm(root, { recursive: true, force: true });
});

function call(route: string, method = "GET", body?: unknown) {
	return fetch(base + route, {
		method,
		headers: body === undefined ? undefined : { "content-type": "application/json" },
		body: body === undefined ? undefined : JSON.stringify(body),
	});
}

async function create(): Promise<string> {
	const res = await call("", "POST", { agent: "coder", server: "local", folder: workspace, askFirst: false });
	expect(res.status).toBe(200);
	return ((await res.json()) as { id: string }).id;
}

async function sendTurn(id: string, text: string) {
	const session = live.at(-1)!;
	const done = new Promise<void>((resolve) => {
		let worked = false;
		const off = session.subscribe((event) => {
			if (event.type === "status") {
				if (event.state !== "idle") worked = true;
				else if (worked) { off(); resolve(); }
			}
		});
	});
	expect((await call(`/${id}/message`, "POST", { text })).status).toBe(200);
	await done;
}

describe("checkpoints", () => {
	it("saves the old content once per turn even with multiple writes to the same file", async () => {
		await writeFile(path.join(workspace, "a.v"), "v0\n");
		const id = await create();
		replies = [
			"@tool write_file\npath: a.v\n---\nv1\n@end",
			"@tool write_file\npath: a.v\n---\nv2\n@end",
			"Done.",
		];
		await sendTurn(id, "Edit a.v twice");
		expect(await readFile(path.join(workspace, "a.v"), "utf8")).toBe("v2\n");

		const res = await call(`/${id}/restore`, "POST", { turn: 1, target: "files" });
		expect(res.status).toBe(200);
		expect(await readFile(path.join(workspace, "a.v"), "utf8")).toBe("v0\n");
	});

	it("deletes a newly created file on restore", async () => {
		const id = await create();
		replies = [
			"@tool write_file\npath: new.v\n---\nmodule n;\nendmodule\n@end",
			"Created.",
		];
		await sendTurn(id, "Create new.v");
		expect(await readFile(path.join(workspace, "new.v"), "utf8")).toContain("module n;");

		const res = await call(`/${id}/restore`, "POST", { turn: 1, target: "files" });
		expect(res.status).toBe(200);
		await expect(stat(path.join(workspace, "new.v"))).rejects.toThrow();
	});

	it("restoring turn 1 after turns 2 and 3 undoes all of them, newest first", async () => {
		await writeFile(path.join(workspace, "a.v"), "t0\n");
		const id = await create();
		replies = [
			"@tool write_file\npath: a.v\n---\nt1\n@end", "Turn 1 done.",
			"@tool write_file\npath: a.v\n---\nt2\n@end", "Turn 2 done.",
			"@tool write_file\npath: a.v\n---\nt3\n@end", "Turn 3 done.",
		];
		await sendTurn(id, "Turn 1");
		await sendTurn(id, "Turn 2");
		await sendTurn(id, "Turn 3");
		expect(await readFile(path.join(workspace, "a.v"), "utf8")).toBe("t3\n");

		const res = await call(`/${id}/restore`, "POST", { turn: 1, target: "files" });
		expect(res.status).toBe(200);
		expect(await readFile(path.join(workspace, "a.v"), "utf8")).toBe("t0\n");
		expect(live.at(-1)!.events).toContainEqual(expect.objectContaining({
			type: "note",
			text: "Restored files to turn 1: 1 file",
		}));
	});

	it("restoring chat cuts events and model history back to just before that turn", async () => {
		const id = await create();
		replies = ["Reply 1", "Reply 2", "Reply 3"];
		await sendTurn(id, "First message");
		await sendTurn(id, "Second message");
		const res = await call(`/${id}/restore`, "POST", { turn: 2, target: "chat" });
		expect(res.status).toBe(200);
		const users = live.at(-1)!.events.filter((e) => e.type === "user");
		expect(users).toHaveLength(1);
		expect((users[0] as { text: string }).text).toBe("First message");
	});

	it("leaves files the agent never touched alone", async () => {
		await writeFile(path.join(workspace, "a.v"), "orig\n");
		await writeFile(path.join(workspace, "user.v"), "user edit\n");
		const id = await create();
		replies = ["@tool write_file\npath: a.v\n---\nagent\n@end", "Done."];
		await sendTurn(id, "Edit a.v");
		await writeFile(path.join(workspace, "user.v"), "user edit 2\n");

		const res = await call(`/${id}/restore`, "POST", { turn: 1, target: "files" });
		expect(res.status).toBe(200);
		expect(await readFile(path.join(workspace, "a.v"), "utf8")).toBe("orig\n");
		expect(await readFile(path.join(workspace, "user.v"), "utf8")).toBe("user edit 2\n");
	});

	it("lists files over 5 MB as not restorable", async () => {
		await writeFile(path.join(workspace, "big.bin"), Buffer.alloc(5 * 1024 * 1024 + 10, 65));
		const id = await create();
		replies = ["@tool write_file\npath: big.bin\n---\nsmall now\n@end", "Done."];
		await sendTurn(id, "Overwrite big.bin");

		const listRes = await call(`/${id}/checkpoints`);
		expect(listRes.status).toBe(200);
		const list = await listRes.json() as { turn: number; files: { path: string; notRestorable?: boolean }[] }[];
		expect(list[0]!.files).toEqual([expect.objectContaining({ path: "big.bin", notRestorable: true })]);
	});

	it("refuses restore while the session is working", async () => {
		const id = await create();
		let release!: () => void;
		waitForReply = new Promise<void>((resolve) => { release = resolve; });
		replies = ["Working reply"];
		try {
			await call(`/${id}/message`, "POST", { text: "Do work" });
			await expect.poll(() => live.at(-1)!.events.some((e) => e.type === "status" && e.state === "working")).toBe(true);
			const res = await call(`/${id}/restore`, "POST", { turn: 1, target: "both" });
			expect(res.status).toBe(409);
		} finally {
			release();
			await expect.poll(() => live.at(-1)!.events.find((e) => e.type === "status")?.state).toBe("idle");
		}
	});

	it("survives a server restart because checkpoints are stored on disk", async () => {
		await writeFile(path.join(workspace, "a.v"), "before\n");
		const id = await create();
		replies = ["@tool write_file\npath: a.v\n---\nafter\n@end", "Done."];
		await sendTurn(id, "Edit a.v");

		await close();
		await start();

		const listRes = await call(`/${id}/checkpoints`);
		expect(listRes.status).toBe(200);
		const list = await listRes.json() as { turn: number; message: string; files: { path: string }[] }[];
		expect(list).toHaveLength(1);
		expect(list[0]!.message).toBe("Edit a.v");
		expect(list[0]!.files[0]!.path).toBe("a.v");

		const res = await call(`/${id}/restore`, "POST", { turn: 1, target: "files" });
		expect(res.status).toBe(200);
		expect(await readFile(path.join(workspace, "a.v"), "utf8")).toBe("before\n");
	});

	it("previews restore actions (restore, delete, conflict with diff) and keeps conflicted files by default", async () => {
		await writeFile(path.join(workspace, "keep.v"), "orig\n");
		await writeFile(path.join(workspace, "clean.v"), "clean0\n");
		const id = await create();
		replies = [
			"@tool write_file\npath: keep.v\n---\nagent1\n@end",
			"@tool write_file\npath: clean.v\n---\nclean1\n@end",
			"@tool write_file\npath: added.v\n---\nadded1\n@end",
			"Done.",
		];
		await sendTurn(id, "Edit three files");

		// Simulate human editing keep.v after the turn finished.
		await writeFile(path.join(workspace, "keep.v"), "human edit\n");

		const previewRes = await call(`/${id}/restore-preview?turn=1`);
		expect(previewRes.status).toBe(200);
		const preview = await previewRes.json() as {
			turn: number;
			files: { path: string; action: string; reason?: string; diff?: { kind: string; text: string }[] }[];
		};
		expect(preview.turn).toBe(1);
		expect(preview.files).toEqual(expect.arrayContaining([
			expect.objectContaining({ path: "clean.v", action: "restore" }),
			expect.objectContaining({ path: "added.v", action: "delete" }),
			expect.objectContaining({ path: "keep.v", action: "conflict", reason: "modified" }),
		]));
		const conflict = preview.files.find((f) => f.path === "keep.v")!;
		expect(conflict.diff?.some((d) => d.kind === "del" && d.text === "human edit")).toBe(true);
		expect(conflict.diff?.some((d) => d.kind === "add" && d.text === "orig")).toBe(true);

		// Restoring by default keeps the human edit on keep.v, restores clean.v, deletes added.v.
		const restoreRes = await call(`/${id}/restore`, "POST", { turn: 1, target: "files" });
		expect(restoreRes.status).toBe(200);
		const restoreBody = await restoreRes.json() as { restored: string[]; skipped?: string[] };
		expect(restoreBody.restored).toEqual(expect.arrayContaining(["clean.v", "added.v"]));
		expect(restoreBody.skipped).toEqual(["keep.v"]);
		expect(await readFile(path.join(workspace, "keep.v"), "utf8")).toBe("human edit\n");
		expect(await readFile(path.join(workspace, "clean.v"), "utf8")).toBe("clean0\n");
		await expect(stat(path.join(workspace, "added.v"))).rejects.toThrow();

		// Explicitly overwriting the conflict restores keep.v to its pre-turn contents.
		const overwriteRes = await call(`/${id}/restore`, "POST", { turn: 1, target: "files", overwriteConflicts: ["keep.v"] });
		expect(overwriteRes.status).toBe(200);
		expect(await readFile(path.join(workspace, "keep.v"), "utf8")).toBe("orig\n");
	});

	it("treats older checkpoints without afterHash as conflicts and keeps current file by default", async () => {
		await writeFile(path.join(workspace, "legacy.v"), "before\n");
		const id = await create();
		replies = ["@tool write_file\npath: legacy.v\n---\nafter\n@end", "Done."];
		await sendTurn(id, "Edit legacy.v");

		// Strip afterHash from manifest.json to simulate a pre-R1 checkpoint.
		const manifestFile = path.join(root, "runs", "sessions", id, "checkpoints", "1", "manifest.json");
		const manifest = JSON.parse(await readFile(manifestFile, "utf8")) as { files: Record<string, unknown>[] };
		for (const f of manifest.files) delete f.afterHash;
		await writeFile(manifestFile, JSON.stringify(manifest, null, "\t"));

		const previewRes = await call(`/${id}/restore-preview?turn=1`);
		expect(previewRes.status).toBe(200);
		const preview = await previewRes.json() as { files: { path: string; action: string; reason?: string; diff?: unknown[] }[] };
		expect(preview.files).toEqual([
			expect.objectContaining({ path: "legacy.v", action: "conflict", reason: "unknown" }),
		]);
		expect(preview.files[0]!.diff).toBeDefined();

		const restoreRes = await call(`/${id}/restore`, "POST", { turn: 1, target: "files" });
		expect(restoreRes.status).toBe(200);
		expect(await readFile(path.join(workspace, "legacy.v"), "utf8")).toBe("after\n");
	});
});
