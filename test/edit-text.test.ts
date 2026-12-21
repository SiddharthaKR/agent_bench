import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { editText } from "../src/tools/edit_text.ts";
import { replaceLines } from "../src/tools/replace_lines.ts";
import { readFile } from "../src/tools/read_file.ts";
import { ALL_TOOLS } from "../src/tools/index.ts";
import { compileAfterEdit } from "../src/tools/edit_compile.ts";
import { FILE_EDIT_TOOLS, planFileChanges } from "../src/tools/file_changes.ts";
import { protectedRefusal } from "../src/tools/edit_policy.ts";
import { checkCall } from "../src/model.ts";
import { parseReply } from "../src/protocol.ts";
import { createSession } from "../src/session.ts";
import type { SessionEvent } from "../src/shared/api.ts";
import type { Session } from "../src/shared/engine.ts";
import type { Exec, ToolContext } from "../src/types.ts";

let ws: string;
let ctx: ToolContext;
const put = (rel: string, text: string) => fs.mkdir(path.dirname(path.join(ws, rel)), { recursive: true }).then(() => fs.writeFile(path.join(ws, rel), text));
const get = (rel: string) => fs.readFile(path.join(ws, rel), "utf8");
const edit = (file: string, oldText: string, newText: string, extra: Record<string, string> = {}) =>
	editText.run({ path: file, content: `${oldText}\n=======\n${newText}`, ...extra }, ctx);

beforeEach(async () => {
	ws = await fs.mkdtemp(path.join(os.tmpdir(), "edit-text-"));
	ctx = { workspace: ws, editViews: new Map() } as unknown as ToolContext;
});
afterEach(() => fs.rm(ws, { recursive: true, force: true }));

describe("edit_text", () => {
	it("is registered, a file-edit tool and an auto-compile tool", () => {
		expect(ALL_TOOLS.some((t) => t.name === "edit_text")).toBe(true);
		expect(FILE_EDIT_TOOLS.has("edit_text")).toBe(true);
	});
	it("replaces one exact match and echoes context", async () => {
		await put("a.v", "l1\nl2\nassign y = a;\nl4\nl5\nl6\n");
		const r = await edit("a.v", "assign y = a;", "assign y = ~a;");
		expect(r.ok).toBe(true);
		expect(r.text).toBe(["Replaced text at line 3 of a.v. File now has 6 lines.", "1| l1", "2| l2", "3| assign y = ~a;", "4| l4", "5| l5"].join("\n"));
		expect(await get("a.v")).toBe("l1\nl2\nassign y = ~a;\nl4\nl5\nl6\n");
	});
	it("accepts a miscounted separator line of equals signs", async () => {
		await put("cli.py", "def main():\n    print(\"ERR: x\")\n");
		const r = await editText.run({ path: "cli.py", content: "ERR:\n========\nERROR:" }, ctx);
		expect(r.ok).toBe(true);
		expect(await get("cli.py")).toBe("def main():\n    print(\"ERROR: x\")\n");
	});
	it("drops merge-conflict style marker lines around the edit", async () => {
		await put("h.py", "def f():\n    return 1\n");
		const r = await editText.run({ path: "h.py", content: "<<<<<<< old\n    return 1\n=======\n    return 2\n>>>>>>> new\n" }, ctx);
		expect(r.ok).toBe(true);
		expect(await get("h.py")).toBe("def f():\n    return 2\n");
	});
	it("replaces multi-line text and can delete", async () => {
		await put("a.txt", "a\nb\nc\nd\n");
		expect((await edit("a.txt", "b\nc", "X\nY\nZ")).ok).toBe(true);
		expect(await get("a.txt")).toBe("a\nX\nY\nZ\nd\n");
		expect((await edit("a.txt", "X\nY\nZ\n", "")).ok).toBe(true);
		expect(await get("a.txt")).toBe("a\nd\n");
	});
	it("accepts old_text and new_text arguments too", async () => {
		await put("a.txt", "hello world\n");
		const r = await editText.run({ path: "a.txt", old_text: "world", new_text: "there" }, ctx);
		expect(r.ok).toBe(true);
		expect(await get("a.txt")).toBe("hello there\n");
	});
	it("says so when nothing matches and changes nothing", async () => {
		await put("a.txt", "alpha\n");
		const r = await edit("a.txt", "beta", "gamma");
		expect(r.ok).toBe(false);
		expect(r.text).toContain("not found");
		expect(r.text).toContain("Nothing changed");
		expect(await get("a.txt")).toBe("alpha\n");
	});
	it("refuses several matches without replace_all, and gives the count", async () => {
		await put("a.txt", "x = 1;\ny = 2;\nx = 1;\n");
		const r = await edit("a.txt", "x = 1;", "x = 9;");
		expect(r.ok).toBe(false);
		expect(r.text).toContain("matches 2 places");
		expect(r.text).toContain("surrounding");
		expect(await get("a.txt")).toBe("x = 1;\ny = 2;\nx = 1;\n");
	});
	it("replaces every match with replace_all", async () => {
		await put("a.txt", "x = 1;\ny = 2;\nx = 1;\n");
		const r = await edit("a.txt", "x = 1;", "x = 9;", { replace_all: "true" });
		expect(r.ok).toBe(true);
		expect(r.text.split("\n")[0]).toBe("Replaced text at 2 places of a.txt (first at line 1). File now has 3 lines.");
		expect(await get("a.txt")).toBe("x = 9;\ny = 2;\nx = 9;\n");
	});
	it("rejects empty old_text", async () => {
		await put("a.txt", "a\n");
		const r = await edit("a.txt", "", "x");
		expect(r.ok).toBe(false);
		expect(r.text).toContain("empty");
		expect(await get("a.txt")).toBe("a\n");
	});
	it("needs the separator line in the body", async () => {
		await put("a.txt", "a\n");
		const r = await editText.run({ path: "a.txt", content: "just text" }, ctx);
		expect(r.ok).toBe(false);
		expect(r.text).toContain("=======");
	});
	it("names a too-short separator line instead of guessing (live RFSoC board counter edit)", async () => {
		// qwen3-8b sent === twice, got the generic message both times, then replaced the wrong line with replace_lines.
		const src = "/*\n header\n*/\nparameter  COUNTER_WIDTH = $clog2(LATCH_VALUE);\n";
		await put("c.sv", src);
		const r = await editText.run({ path: "c.sv", content: "parameter  COUNTER_WIDTH = $clog2(LATCH_VALUE);\n===\nparameter  COUNTER_WIDTH = $clog2(LATCH_VALUE + 1);" }, ctx);
		expect(r.ok).toBe(false);
		expect(r.text).toContain("line 2");
		expect(r.text).toContain("3 equals signs");
		expect(r.text).toContain("=======");
		// A short line is never taken as the separator: a Markdown === underline could be meant as text.
		expect(await get("c.sv")).toBe(src);
	});
	it("falls back to a whitespace-tolerant match when it is unique, and says so", async () => {
		await put("a.v", "module a;\n    wire   x;\n\tassign x = 1;   \nendmodule\n");
		const r = await edit("a.v", "wire   x;\n  assign x = 1;", "wire x;\nassign x = 0;");
		expect(r.ok).toBe(true);
		expect(r.text).toContain("no exact match");
		expect(await get("a.v")).toBe("module a;\nwire x;\nassign x = 0;\nendmodule\n");
	});
	it("refuses an ambiguous whitespace-tolerant match", async () => {
		await put("a.txt", "  foo\nbar\n    foo\nbar\n");
		const r = await edit("a.txt", "foo\n bar", "x");
		expect(r.ok).toBe(false);
		expect(r.text).toContain("matches 2 places");
		expect(await get("a.txt")).toBe("  foo\nbar\n    foo\nbar\n");
	});
	it("preserves CRLF line endings", async () => {
		await put("a.txt", "one\r\ntwo\r\nthree\r\n");
		expect((await edit("a.txt", "two", "2a\n2b")).ok).toBe(true);
		expect(await get("a.txt")).toBe("one\r\n2a\r\n2b\r\nthree\r\n");
	});
	it("preserves a missing final newline", async () => {
		await put("a.txt", "one\ntwo");
		await edit("a.txt", "two", "2");
		expect(await get("a.txt")).toBe("one\n2");
	});
	it("refuses paths outside the workspace, folders and missing files", async () => {
		expect((await edit("../evil.txt", "a", "b")).text).toContain("outside the project folder");
		expect((await edit("/abs.txt", "a", "b")).ok).toBe(false);
		await fs.mkdir(path.join(ws, "dir"));
		expect((await edit("dir", "a", "b")).text).toContain("folder");
		expect(await edit("no.txt", "a", "b")).toEqual({ ok: false, text: "File not found: no.txt" });
	});
	it("honours protected files", async () => {
		await put("given.v", "module g; endmodule\n");
		const c = { ...ctx, protect: ["given.v"] } as ToolContext;
		const r = await editText.run({ path: "given.v", content: "g\n=======\nh" }, c);
		expect(r.ok).toBe(false);
		expect(r.text).toContain("is given and must not be changed");
		expect(protectedRefusal("edit_text", { path: "given.v" }, { ...c, protect: ["given.v"] })).toContain("given");
		expect(await get("given.v")).toBe("module g; endmodule\n");
	});
	it("keeps replace_lines numbering honest after an edit when a view exists", async () => {
		await put("a.txt", Array.from({ length: 10 }, (_, i) => `L${i + 1}`).join("\n") + "\n");
		await readFile.run({ path: "a.txt" }, ctx);
		await replaceLines.run({ path: "a.txt", from: 1, to: 1, content: "A\n" }, ctx);
		await edit("a.txt", "L5", "five\nfive-b");
		const stale = await replaceLines.run({ path: "a.txt", from: 11, to: 11, content: "x" }, ctx);
		expect(stale.ok).toBe(false);
		expect(stale.text).toContain("Read the file again");
	});
	it("plans the same change for approval, checkpoint and file tracking", async () => {
		await put("a.txt", "a\r\nb\r\nc\r\n");
		const plan = await planFileChanges("edit_text", { path: "a.txt", content: "b\n=======\nB" }, ctx);
		expect(plan).toEqual([{ path: "a.txt", before: "a\nb\nc\n", after: "a\nB\nc\n", isNew: false }]);
		expect(await planFileChanges("edit_text", { path: "a.txt", content: "zzz\n=======\nB" }, ctx)).toBeNull();
		expect(await planFileChanges("edit_text", { path: "new.txt", content: "a\n=======\nB" }, ctx)).toBeNull();
	});
	it("parses from the text protocol and checks arguments", () => {
		const parsed = parseReply("@tool edit_text\npath: a.v\n---\nold line\n=======\nnew line\n@end");
		expect(parsed.kind).toBe("call");
		if (parsed.kind !== "call") return;
		const checked = checkCall(parsed.call, [editText]);
		expect(checked).toEqual({ ok: true, args: { path: "a.v", content: "old line\n=======\nnew line" } });
		expect(editText.body).toBeDefined();
	});
	it("compiles .v files after the edit like replace_lines", async () => {
		await put("a.v", "module a; endmodule\n");
		const calls: string[] = [];
		const c = { workspace: ws, commands: {}, exec: (async () => { calls.push("x"); return { code: 0, stdout: "", stderr: "" }; }) as unknown as Exec } as unknown as ToolContext;
		const out = await compileAfterEdit("edit_text", { path: "a.v" }, false, c);
		expect(out?.status).toBe("skipped");
		expect(out?.text).toContain("no compile command is configured");
		expect(await compileAfterEdit("edit_text", { path: "a.txt" }, false, c)).toBeUndefined();
	});
});

describe("edit_text in a session", () => {
	let root: string;
	let workspace: string;
	const okExec: Exec = async () => ({ code: 0, stdout: "", stderr: "", timedOut: false, notFound: false });
	const fake = (replies: string[]) => {
		let n = 0;
		return (async () => new Response(JSON.stringify({ choices: [{ message: { content: replies[n++] ?? "Done." }, finish_reason: "stop" }], usage: { prompt_tokens: 5, completion_tokens: 5 } }), { status: 200, headers: { "content-type": "application/json" } })) as unknown as typeof fetch;
	};
	const until = (session: Session, test: (e: SessionEvent) => boolean) => new Promise<SessionEvent>((resolve) => {
		const seen = session.events.find(test);
		if (seen) return resolve(seen);
		const off = session.subscribe((e) => { if (test(e)) { off(); resolve(e); } });
	});
	const idle = (session: Session) => { let worked = false; return until(session, (e) => { if (e.type !== "status") return false; if (e.state !== "idle") worked = true; return worked && e.state === "idle"; }); };
	const open = async (askFirst: boolean, replies: string[]) => {
		root = await fs.mkdtemp(path.join(os.tmpdir(), "edit-text-session-"));
		workspace = path.join(root, "work");
		await fs.mkdir(path.join(root, "agents", "fpga"), { recursive: true });
		await fs.mkdir(workspace, { recursive: true });
		await fs.writeFile(path.join(root, "agents", "fpga", "agent.json"), JSON.stringify({ name: "FPGA agent", tools: ["edit_text"], smallFileLines: 0 }));
		await fs.writeFile(path.join(root, "agents", "fpga", "prompt.md"), "You are an engineer.\n");
		await fs.writeFile(path.join(workspace, "a.v"), "module a;\nwire x;\nendmodule\n");
		return createSession({ id: "s1", agentDir: path.join(root, "agents", "fpga"), workspace, server: { baseUrl: "http://fake/v1", model: "fake" }, commands: { compile: [], simulate: [] }, runsDir: path.join(root, "runs"), askFirst, exec: okExec, fetchFn: fake(replies) });
	};
	afterEach(() => fs.rm(root, { recursive: true, force: true }));

	it("shows a proposal diff, waits for approval, then applies and records a checkpoint", async () => {
		const session = await open(true, ["@tool edit_text\npath: a.v\n---\nwire x;\n=======\nwire y;\n@end", "Renamed."]);
		const done = idle(session);
		session.send("Rename x.");
		const proposal = await until(session, (e) => e.type === "proposal" && e.state === "pending") as Extract<SessionEvent, { type: "proposal" }>;
		expect(proposal.diff).toContainEqual(expect.objectContaining({ kind: "add", text: "wire y;" }));
		expect(await fs.readFile(path.join(workspace, "a.v"), "utf8")).toContain("wire x;");
		session.resolve(proposal.id, true);
		await done;
		expect(await fs.readFile(path.join(workspace, "a.v"), "utf8")).toBe("module a;\nwire y;\nendmodule\n");
		const files = await fs.readdir(path.join(root, "runs", "sessions", "s1", "checkpoints", "1"), { recursive: true });
		expect(files.length).toBeGreaterThan(0);
	});
	it("does not change the file when the user rejects it", async () => {
		const session = await open(true, ["@tool edit_text\npath: a.v\n---\nwire x;\n=======\nwire y;\n@end", "Ok."]);
		const done = idle(session);
		session.send("Rename x.");
		const proposal = await until(session, (e) => e.type === "proposal" && e.state === "pending") as Extract<SessionEvent, { type: "proposal" }>;
		session.resolve(proposal.id, false);
		await done;
		expect(await fs.readFile(path.join(workspace, "a.v"), "utf8")).toBe("module a;\nwire x;\nendmodule\n");
	});
});
