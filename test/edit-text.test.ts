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
	it("refuses old_text without new_text instead of deleting the match (Codex CR-01)", async () => {
		await put("a.txt", "hello world\n");
		const r = await editText.run({ path: "a.txt", old_text: "world" }, ctx);
		expect(r.ok).toBe(false);
		expect(r.text).toContain("new_text");
		expect(await get("a.txt")).toBe("hello world\n");
		expect(await planFileChanges("edit_text", { path: "a.txt", old_text: "world" }, ctx)).toBeNull();
		expect((await editText.run({ path: "a.txt", old_text: "world", new_text: "" }, ctx)).ok).toBe(true);
		expect(await get("a.txt")).toBe("hello \n");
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
	it("reads a too-short separator as the separator when it is the only one and the edit is clear (RV4b, live RFSoC board counter edit)", async () => {
		// qwen3-8b sent === twice, got the generic message both times, then replaced the wrong line with replace_lines.
		const src = "/*\n header\n*/\nparameter  COUNTER_WIDTH = $clog2(LATCH_VALUE);\n";
		await put("c.sv", src);
		const r = await editText.run({ path: "c.sv", content: "parameter  COUNTER_WIDTH = $clog2(LATCH_VALUE);\n===\nparameter  COUNTER_WIDTH = $clog2(LATCH_VALUE + 1);" }, ctx);
		expect(r.ok).toBe(true);
		expect(r.text).toContain("read your line of 3 equals signs as the ======= line");
		expect(await get("c.sv")).toBe("/*\n header\n*/\nparameter  COUNTER_WIDTH = $clog2(LATCH_VALUE + 1);\n");
	});
	it("still names a too-short separator when it is not clear: Markdown, two of them, old text absent, or no change (RV4b)", async () => {
		await put("c.sv", "a = 1;\nb = 2;\n");
		await put("doc.md", "Title\n=====\na = 1;\n");
		const refusals = [
			{ path: "doc.md", content: "a = 1;\n===\na = 2;" },
			{ path: "c.sv", content: "a = 1;\n===\na = 2;\n===\nb = 3;" },
			{ path: "c.sv", content: "z = 9;\n===\nz = 8;" },
			{ path: "c.sv", content: "a = 1;\n====\na = 1;" },
		];
		for (const call of refusals) {
			const r = await editText.run(call, ctx);
			expect(r.ok).toBe(false);
		}
		expect((await editText.run(refusals[0]!, ctx)).text).toContain("3 equals signs");
		expect(await get("c.sv")).toBe("a = 1;\nb = 2;\n");
		expect(await get("doc.md")).toBe("Title\n=====\na = 1;\n");
	});
	// Daily H1.4, RFSoC board t08: the first call sent only the new method, with no separator; the reply named the format alone.
	it("says how to insert when a body with no separator has none of the file's lines", async () => {
		await put("rx.py", "class P:\n    def __init__(self):\n        pass\n");
		const r = await editText.run({ path: "rx.py", content: "    def send(self, n):\n        self.n = n\n" }, ctx);
		expect(r.ok).toBe(false);
		expect(r.text).toContain("None of these lines are in rx.py, so this looks like new code only. To add it, give an existing line next to where it goes as the old text, then =======, then that line with your new code.");
		// A body with lines from the file gets only the format message.
		const near = await editText.run({ path: "rx.py", content: "        pass\n        return\n" }, ctx);
		expect(near.text).not.toContain("looks like new code only");
		expect(await get("rx.py")).toBe("class P:\n    def __init__(self):\n        pass\n");
	});
	// RFSoC board t08 (c6d8-s2, b711-s4): five identical refused calls after that message. The reply now gives a call to send
	// as is, anchored on the file's last line copied exactly; sending it adds the code and changes nothing else.
	it("gives a ready call that appends new code after the file's last line, which applies as given", async () => {
		const src = "class P:\n    def __init__(self):\n        pass\n\n    def go(self):\n        self.write(4, 0)\n\n";
		await put("rx.py", src);
		const r = await editText.run({ path: "rx.py", content: "    def send(self, n):\n        self.n = n\n" }, ctx);
		expect(r.text).toContain("To add it at the end of rx.py, send exactly this (its old text is the file's last line, copied):\n@tool edit_text\npath: rx.py\n---\n        self.write(4, 0)\n=======\n        self.write(4, 0)\n    def send(self, n):\n        self.n = n\n@end");
		const call = /@tool edit_text\npath: rx\.py\n---\n([\s\S]*?)\n@end/.exec(r.text)![1]!;
		const applied = await editText.run({ path: "rx.py", content: call }, ctx);
		expect(applied.ok).toBe(true);
		expect(await get("rx.py")).toBe("class P:\n    def __init__(self):\n        pass\n\n    def go(self):\n        self.write(4, 0)\n    def send(self, n):\n        self.n = n\n\n");
	});
	it("puts appended HDL before the closing endmodule, and widens the anchor until it is unique", async () => {
		await put("m.v", "module m(input a, output y);\nassign y = a;\nendmodule\n");
		const r = await editText.run({ path: "m.v", content: "wire unused_b;\n" }, ctx);
		expect(r.text).toContain("before its last line");
		const call = /@tool edit_text\npath: m\.v\n---\n([\s\S]*?)\n@end/.exec(r.text)![1]!;
		expect((await editText.run({ path: "m.v", content: call }, ctx)).ok).toBe(true);
		expect(await get("m.v")).toBe("module m(input a, output y);\nassign y = a;\nwire unused_b;\nendmodule\n");
		// Two modules end with the same line: the anchor takes the last two lines, which are unique.
		await put("two.v", "module a; endmodule\nmodule b;\nendmodule\n");
		const two = await editText.run({ path: "two.v", content: "wire w;\n" }, ctx);
		expect(two.text).toContain("the file's last 2 lines");
		expect((await editText.run({ path: "two.v", content: /---\n([\s\S]*?)\n@end/.exec(two.text)![1]! }, ctx)).ok).toBe(true);
		expect(await get("two.v")).toBe("module a; endmodule\nmodule b;\nwire w;\nendmodule\n");
	});
	describe("a --- line used as the separator (Daily H1.1, RFSoC board t04 approve-all)", () => {
		// Sanitized shape of the recorded call: header comment, port list, and old/new split by a bare --- line.
		const src = "/*\n  header --- not a separator\n*/\nmodule ff #(parameter W = 4)(\n    input wire [W-1:0] d,\n    input wire clk,\n    output reg [W-1:0] q\n    );\nalways @(posedge clk) q <= d;\nendmodule\n";
		const oldPorts = "module ff #(parameter W = 4)(\n    input wire [W-1:0] d,\n    input wire clk,\n    output reg [W-1:0] q\n    );";
		const newPorts = "module ff #(parameter W = 4)(\n    input wire [W-1:0] d,\n    input wire clk,\n    input wire clear,\n    output reg [W-1:0] q\n    );";
		it("applies the edit when the old part matches the file once, and says how it read the call", async () => {
			await put("ff.v", src);
			const r = await editText.run({ path: "ff.v", replace_all: "true", content: `${oldPorts}\n---\n${newPorts}\n` }, ctx);
			expect(r.ok).toBe(true);
			expect(r.text).toContain("---");
			expect(r.text).toContain("=======");
			expect(await get("ff.v")).toBe(src.replace(oldPorts, newPorts));
		});
		it("plans the same recovered change for approval", async () => {
			await put("ff.v", src);
			const plan = await planFileChanges("edit_text", { path: "ff.v", content: `${oldPorts}\n---\n${newPorts}` }, ctx);
			expect(plan).toEqual([{ path: "ff.v", before: src, after: src.replace(oldPorts, newPorts), isNew: false }]);
		});
		it("does not recover when the old part is not in the file, and names the separator", async () => {
			await put("ff.v", src);
			const r = await editText.run({ path: "ff.v", content: "input wire rst,\n---\ninput wire clear," }, ctx);
			expect(r.ok).toBe(false);
			expect(r.text).toContain("Your text has a --- line between old and new text");
			expect(r.text).toContain("=======");
			expect(await get("ff.v")).toBe(src);
		});
		it("does not recover an ambiguous old part, two --- lines, an empty or unchanged new part", async () => {
			await put("dup.v", "x = 1;\ny = 2;\nx = 1;\n");
			for (const content of ["x = 1;\n---\nx = 9;", "y = 2;\n---\na\n---\nb", "y = 2;\n---\n", "y = 2;\n---\ny = 2;"]) {
				const r = await editText.run({ path: "dup.v", content }, ctx);
				expect(r.ok, content).toBe(false);
			}
			expect(await get("dup.v")).toBe("x = 1;\ny = 2;\nx = 1;\n");
			expect(await planFileChanges("edit_text", { path: "dup.v", content: "x = 1;\n---\nx = 9;" }, ctx)).toBeNull();
		});
		it("keeps CRLF endings and Japanese comments, and stays refused for a protected file", async () => {
			const crlf = "// 入力ポート一覧\r\nmodule m(input a,\r\n  output y);\r\nendmodule\r\n";
			await put("m.v", crlf);
			const r = await editText.run({ path: "m.v", content: "// 入力ポート一覧\nmodule m(input a,\n---\n// 入力ポート一覧\nmodule m(input a, input clear," }, ctx);
			expect(r.ok).toBe(true);
			expect(await get("m.v")).toBe("// 入力ポート一覧\r\nmodule m(input a, input clear,\r\n  output y);\r\nendmodule\r\n");
			await put("given.v", "wire a;\n");
			const refused = await editText.run({ path: "given.v", content: "wire a;\n---\nwire b;" }, { ...ctx, protect: ["given.v"] } as ToolContext);
			expect(refused.ok).toBe(false);
			expect(refused.text).toContain("must not be changed");
			expect(await get("given.v")).toBe("wire a;\n");
		});
		it("re-checks the old part against the file as it is when the call runs", async () => {
			await put("ff.v", src);
			const args = { path: "ff.v", content: `${oldPorts}\n---\n${newPorts}` };
			expect(await planFileChanges("edit_text", args, ctx)).not.toBeNull();
			await put("ff.v", src.replace("input wire clk,", "input wire clk_in,"));
			const r = await editText.run(args, ctx);
			expect(r.ok).toBe(false);
			expect(await get("ff.v")).toContain("clk_in");
		});
		it("needs an exact match for the old part, and leaves text already in the file literal (Codex CR-02)", async () => {
			const py = "def f():\n    if a:\n        return 1\n";
			await put("f.py", py);
			// Matches only when indentation is ignored: not recovered, in preview or on write.
			const loose = { path: "f.py", content: "if a:\n    return 1\n---\nif a:\n    return 2" };
			expect((await editText.run(loose, ctx)).ok).toBe(false);
			expect(await planFileChanges("edit_text", loose, ctx)).toBeNull();
			expect(await get("f.py")).toBe(py);
			// The whole body, --- included, is already in the file: a Markdown rule, not a separator.
			const md = "# Notes\nold line\n---\nnext line\n";
			await put("n.md", md);
			const literal = { path: "n.md", content: "old line\n---\nnext line" };
			expect((await editText.run(literal, ctx)).ok).toBe(false);
			expect(await planFileChanges("edit_text", literal, ctx)).toBeNull();
			expect(await get("n.md")).toBe(md);
		});
		it("keeps longer dash rules literal, as in a Python docstring", async () => {
			const py = 'def f():\n    """Doc.\n\n    Parameters\n    ----------\n    """\n    return 1\n';
			await put("f.py", py);
			const r = await editText.run({ path: "f.py", content: "    Parameters\n    ----------\n    return 2" }, ctx);
			expect(r.ok).toBe(false);
			expect(await get("f.py")).toBe(py);
		});
		it("still uses ======= when the body also has a literal --- line", async () => {
			await put("n.md", "# T\n---\nold\n");
			const r = await editText.run({ path: "n.md", content: "---\nold\n=======\n---\nnew" }, ctx);
			expect(r.ok).toBe(true);
			expect(await get("n.md")).toBe("# T\n---\nnew\n");
		});
	});
	describe("no-match feedback (Daily H1.4, RFSoC board t08)", () => {
		const py = "class G(Base):\n    \"\"\"Doc.\n\n    Attributes\n    ----------\n    size : an int\n    \"\"\"\n\n    def __init__(self, d):\n        super().__init__(d)\n";
		it("refuses old and new text that are the same, even when old matches", async () => {
			await put("g.py", py);
			const r = await edit("g.py", "    def __init__(self, d):", "    def __init__(self, d):");
			expect(r.ok).toBe(false);
			expect(r.text).toMatch(/same/i);
			expect(await get("g.py")).toBe(py);
		});
		it("names the first line that differs after a matching start", async () => {
			await put("g.py", py);
			const r = await edit("g.py", "class G(Base):\n    \"\"\"Doc.\n\n    Attributes\n    size : a float", "x");
			expect(r.ok).toBe(false);
			expect(r.text).toContain("lines 1-4");
			expect(r.text).toContain("line 5");
			expect(r.text).toContain("----------");
			expect(r.text).toContain("size : a float");
		});
		it("says when no line of old_text is in the file, as when new code is sent as the old text", async () => {
			await put("g.py", py);
			const r = await edit("g.py", "    def send(self, n):\n        self.size = n", "    def send(self, n):\n        self.size = n\n        self.go = 1");
			expect(r.ok).toBe(false);
			expect(r.text).toMatch(/none of the 2 lines/i);
			expect(r.text).toMatch(/existing line/i);
		});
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

describe("replace_lines with edit_text separators (Daily H1, RFSoC board t04 b711-s2)", () => {
	// The recorded calls sent "old / === / new" to replace_lines eight times; each landed, filling the port list with ===.
	let root: string;
	let ctx: ToolContext;
	beforeEach(async () => { root = await fs.mkdtemp(path.join(os.tmpdir(), "rl-sep-")); ctx = { workspace: root, commands: { compile: [], simulate: [] }, exec: async () => ({ code: 0, stdout: "", stderr: "", timedOut: false, notFound: false }) }; });
	afterEach(() => fs.rm(root, { recursive: true, force: true }));
	const src = "module ff(\n    input wire clk,\n    input wire reset,\n    output reg q\n);\nendmodule\n";
	it("refuses a separator line in a code file, changes nothing, and names edit_text", async () => {
		await fs.writeFile(path.join(root, "ff.v"), src);
		for (const content of ["input wire reset,\n===\ninput wire reset,\ninput wire clear,", "    input wire reset,\n=======\n    input wire clear,"]) {
			const r = await replaceLines.run({ path: "ff.v", from: 3, to: 3, content }, ctx);
			expect(r.ok).toBe(false);
			expect(r.text).toBe("Not applied: line 2 of your text is a line of = signs, which is edit_text's separator, not code. replace_lines takes only the new lines that replace lines 3-3. Nothing changed.");
			expect(await planFileChanges("replace_lines", { path: "ff.v", from: 3, to: 3, content }, ctx)).toBeNull();
		}
		expect(await fs.readFile(path.join(root, "ff.v"), "utf8")).toBe(src);
	});
	it("keeps = underlines in Markdown and text files", async () => {
		await fs.writeFile(path.join(root, "notes.md"), "a\nb\n");
		expect((await replaceLines.run({ path: "notes.md", from: 1, to: 1, content: "Title\n=====" }, ctx)).ok).toBe(true);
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

// RFSoC board t04: every graded round where t04 failed (b711-s2, b711-s4, c6d8-s3) sent several changes in one edit_text
// body, separated by --- lines, with === separators and once a second @tool call inside it. The replies named only the
// separator, so the model resent the same call until the loop guard stopped it.
describe("edit_text with several changes in one body (RFSoC board t04)", () => {
	const DFF = "`timescale 1ns / 1ps\nmodule dff_en_reset_vector #(parameter SIZE = 4, DELAY = 3)(\n    input wire [SIZE-1:0] d,\n    input wire clk,\n    input wire en,\n    input wire reset,\n    output reg [SIZE-1:0] q\n    );\n    \n    always @(posedge clk)\n    begin \n        if(reset)\n            q<= #DELAY 0;\n        else if(en)\n            q<= #DELAY d;            \n    end\n    \nendmodule\n";
	const rel = "boards/ip/dff_en_reset_vector_1.0/dff_en_reset_vector.v";
	const header = "module dff_en_reset_vector #(parameter SIZE = 4, DELAY = 3)(\n    input wire [SIZE-1:0] d,\n    input wire clk,\n    input wire en,\n    input wire reset,\n    output reg [SIZE-1:0] q\n    );";
	const withClear = header.replace("    input wire reset,\n", "    input wire reset,\n    input wire clear,\n");
	const block = "always @(posedge clk)\n    begin \n        if(reset)\n            q<= #DELAY 0;\n        else if(en)\n            q<= #DELAY d;            \n    end";

	it("refuses two changes in one call, changes nothing, and gives the first as a ready call (b711-s4)", async () => {
		await put(rel, DFF);
		const body = `${header}\n===\n${withClear}\n---\n${block}\n===\n${block.replace("else if(en)", "else if(clear)\n            q<= #DELAY 0;\n        else if(en)")}`;
		const out = await editText.run({ path: rel, replace_all: "true", content: body }, ctx);
		expect(out.ok).toBe(false);
		expect(await get(rel)).toBe(DFF);
		expect(out.text).toContain("edit_text makes one change per call, and your text has 2 changes separated by --- lines. Nothing changed. Send them one at a time.");
		expect(out.text).toContain(`The first, ready to send (its separator written as =======):\n@tool edit_text\npath: ${rel}\n---\n${header}\n=======\n${withClear}\n@end`);
		// The ready call applies as given.
		const ready = out.text.split("---\n").slice(1).join("---\n").replace(/\n@end[\s\S]*$/, "");
		expect((await editText.run({ path: rel, content: ready }, ctx)).ok).toBe(true);
		expect(await get(rel)).toContain("input wire clear,");
	});

	it("names a second call inside the body and old text the file does not have (c6d8-s3)", async () => {
		await put(rel, DFF);
		const body = "input wire clear\n=======\ninput wire clear\n---\noutput reg [SIZE-1:0] q\n=======\noutput reg [SIZE-1:0] q\n---\nalways @(posedge clk)\n===\nalways @(posedge clk)\n===\n        else if(en)\n===\n        else if(en || clear)\n---\n@tool compile\nfiles: " + rel;
		const out = await editText.run({ path: rel, replace_all: "true", content: body }, ctx);
		expect(out.ok).toBe(false);
		expect(await get(rel)).toBe(DFF);
		expect(out.text).toContain("your text has 3 changes separated by --- lines, and another call (@tool compile) inside it before @end.");
		expect(out.text).toContain(`None of them is ready to apply: in the first, the old text "input wire clear" is not in ${rel}. Old text must be lines the file has now; to add a line, use the line it goes after as old text, then =======, then that line with the new one.`);
	});

	it("keeps a single change whose new text has a --- line and a heading underline", async () => {
		await put("notes.md", "# Notes\nold line\n");
		const out = await editText.run({ path: "notes.md", content: "old line\n=======\nnew line\n---\nTitle\n===" }, ctx);
		expect(out.ok).toBe(true);
		expect(await get("notes.md")).toBe("# Notes\nnew line\n---\nTitle\n===\n");
	});
});

// RFSoC board t03/t05: 16 of 45 distinct graded edit_text calls were a whole module with replace_all: true and no separator,
// meaning a rewrite of the file. The reply named only the missing separator, and the model resent or alternated.
describe("edit_text with a whole module and no separator (RFSoC board t03, t05)", () => {
	const bench = "`timescale 1ns/1ps\nmodule tb_counter;\n  reg clk;\n  initial clk = 0;\n  always #5 clk = ~clk;\n  initial begin\n    #20 $display(\"PASS\");\n    $finish;\n  end\nendmodule\n";
	it("says the text is the whole module and sends it to write_file, changing nothing", async () => {
		await put("tb_counter.v", bench);
		const rewrite = bench.replace("#20", "#40").replace("`timescale 1ns/1ps\n", "// rewritten\n");
		const out = await editText.run({ path: "tb_counter.v", replace_all: "true", content: rewrite }, ctx);
		expect(out.ok).toBe(false);
		expect(await get("tb_counter.v")).toBe(bench);
		expect(out.text).toBe("edit_text changes part of a file: old text, a line =======, then new text. Your text has no ======= line and is a whole new version of module tb_counter, which tb_counter.v already defines, so it looks like a rewrite of the file. To replace the whole file, send the same text with write_file (path: tb_counter.v) instead. (replace_all: true replaces every match of the old text; it does not replace the file.) Nothing changed.");
	});
	it("keeps the other hints for a new module, a part of a module, or a separator typo", async () => {
		await put("tb_counter.v", bench);
		const other = await editText.run({ path: "tb_counter.v", content: "module helper;\nendmodule" }, ctx);
		expect(other.text).not.toContain("write_file");
		const part = await editText.run({ path: "tb_counter.v", content: "    #20 $display(\"PASS\");\n===\n    #40 $display(\"PASS\");" }, ctx);
		expect(part.text).toContain("3 equals signs");
	});
});

describe("a --- line between old and new text (RFSoC board t03 c7880aa4-s1)", () => {
	// The run sent the same checks on both sides of a --- line to edit_text; the reply said "Line 13 is ---", and the
	// model then ran replace_lines from 13 to 13 with the same body, which wrote the --- into the bench and broke it.
	let root: string;
	let ctx: ToolContext;
	beforeEach(async () => { root = await fs.mkdtemp(path.join(os.tmpdir(), "et-dash-")); ctx = { workspace: root, commands: { compile: [], simulate: [] }, exec: async () => ({ code: 0, stdout: "", stderr: "", timedOut: false, notFound: false }) }; });
	afterEach(() => fs.rm(root, { recursive: true, force: true }));
	const checks = "\td = 5; en = 1; tick;\n\tcheck_hex(\"q\", q, 5);\n\td = 5; en = 0; tick;\n\tcheck_hex(\"q\", q, 5);";
	const bench = `module tb;\n\treg clk;\n\treg [3:0] d;\n\treg en;\n\twire [3:0] q;\n\tinitial begin\n${checks}\n\tend\nendmodule\n`;

	it("says the two sides are the same and gives no line number that reads as a file line", async () => {
		await fs.writeFile(path.join(root, "tb.v"), bench);
		const r = await editText.run({ path: "tb.v", replace_all: "true", content: `${checks}\n---\n${checks}` }, ctx);
		expect(r.ok).toBe(false);
		expect(r.text).toContain("the text before and after that --- line is the same, so nothing would change");
		expect(r.text).not.toMatch(/\bLine \d+ is ---/);
		expect(await fs.readFile(path.join(root, "tb.v"), "utf8")).toBe(bench);
	});

	it("replace_lines refuses a bare --- line in Verilog, Tcl and Python, and keeps it in VHDL, Markdown and YAML", async () => {
		await fs.writeFile(path.join(root, "tb.v"), bench);
		const r = await replaceLines.run({ path: "tb.v", from: 7, to: 10, content: `${checks}\n---\n${checks}` }, ctx);
		expect(r.ok).toBe(false);
		expect(r.text).toBe("Not applied: line 5 of your text is ---, which is not code in tb.v. replace_lines takes only the new lines that replace lines 7-10, with no old text and no separator. Nothing changed.");
		expect(await planFileChanges("replace_lines", { path: "tb.v", from: 7, to: 10, content: `${checks}\n---\n${checks}` }, ctx)).toBeNull();
		expect(await fs.readFile(path.join(root, "tb.v"), "utf8")).toBe(bench);
		for (const name of ["run.tcl", "check.py"]) {
			await fs.writeFile(path.join(root, name), "a\nb\n");
			expect((await replaceLines.run({ path: name, from: 1, to: 1, content: "x\n---\ny" }, ctx)).ok, name).toBe(false);
		}
		for (const name of ["top.vhd", "notes.md", "cfg.yaml"]) {
			await fs.writeFile(path.join(root, name), "a\nb\n");
			expect((await replaceLines.run({ path: name, from: 1, to: 1, content: "x\n---\ny" }, ctx)).ok, name).toBe(true);
		}
	});
});
