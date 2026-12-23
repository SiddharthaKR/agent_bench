import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { RepairStall } from "../src/repair-stall.ts";
import { editTexts, planEditText } from "../src/tools/edit_text.ts";
import { sectionProblem } from "../src/tools/tb_checks.ts";

// Codex review of all 25 edit_text attempts in 493466b-s1: no separator leniency; specific refusals instead.
describe("edit_text with another call inside", () => {
	it("refuses a nested @tool even without a separator, and never runs it", () => {
		const r = editTexts({ path: "receiver.py", content: "    def send(self, n):\n@tool write_file\npath: receiver.py\n---\nx = 1" }, "class A:\n    pass\n");
		expect(r).toMatchObject({ ok: false, text: expect.stringContaining("another call (@tool write_file) inside it before @end. Nothing changed, and that call was not run.") });
	});
	// cd49f011-s1 t08 (twice): old text, a stray --- line, =======, new text, ---, then @tool run_shell. Read as one change.
	// RV4c: when that change is complete and its old text is in the file once, it is applied; the inner call is never run.
	it("reads a stray --- before the separator as part of one change and applies it, without the nested call", () => {
		const source = "class A:\n    def send(self):\n        pass\n\nclass B:\n    pass\n";
		const content = "    def send(self):\n        pass\n---\n=======\n    def send(self, n):\n        self.n = n\n---\n@tool run_shell\ncommand: python -m pip install pynq";
		const r = editTexts({ path: "receiver.py", content, replace_all: "true" }, source);
		expect(r).toMatchObject({ ok: true, recovered: "nested-call", nestedCall: "@tool run_shell", oldText: "    def send(self):\n        pass", newText: "    def send(self, n):\n        self.n = n" });
		// The same shape whose old text is not in the file once gets no ready call and names the missing line.
		const missing = editTexts({ path: "receiver.py", content: content.replace("    def send(self):\n        pass\n---", "    def recv(self):\n        pass\n---") }, source);
		expect((missing as { text: string }).text).toContain("It is not ready to apply: 1 of 2 lines of old_text are in receiver.py, but not starting at line 1 (def recv(self):).");
		expect((missing as { text: string }).text).not.toContain("ready to send");
	});
	// cd49f011-s2/s3 t04 (6 calls): the port list sent without its indent, ===, the new list, ---, then another call.
	// RV4c: applied with the file's own lines and indentation; two changes before the nested call are still only offered.
	it("applies the port-list change with the file's own indentation when only indentation differs, and names an identical edit", () => {
		const source = "module dff (\n    input wire clk,\n    input wire en,\n    output reg q\n    );\nendmodule\n";
		const content = "input wire clk,\ninput wire en,\noutput reg q\n===\ninput wire clk,\ninput wire en,\ninput wire clear,\noutput reg q\n---\n@tool replace_lines\npath: dff.v";
		const parsed = editTexts({ path: "dff.v", content }, source);
		expect(parsed).toMatchObject({ ok: true, recovered: "nested-call", oldText: "    input wire clk,\n    input wire en,\n    output reg q" });
		const two = (editTexts({ path: "dff.v", content: content.replace("---\n@tool", "---\nendmodule\n=======\nendmodule // dff\n---\n@tool") }, source) as { text: string }).text;
		expect(two).toContain("ready to send with the file's own lines and indentation (lines 2-4):\n@tool edit_text\npath: dff.v\n---\n    input wire clk,\n    input wire en,\n    output reg q\n=======\n    input wire clk,\n    input wire en,\n    input wire clear,\n    output reg q\n@end");
		const plan = planEditText(source, (parsed as { oldText: string }).oldText, (parsed as { newText: string }).newText, false, "dff.v");
		expect(plan).toMatchObject({ ok: true, tolerant: false });
		expect((plan as { after: string }).after).toBe("module dff (\n    input wire clk,\n    input wire en,\n    input wire clear,\n    output reg q\n    );\nendmodule\n");
		// Mixed indentation in the file (a Python body): no canonical call; the indentation is not guessed.
		const py = "class A:\n    def f(self):\n        return 1\n";
		const mixed = (editTexts({ path: "a.py", content: "def f(self):\nreturn 1\n===\ndef f(self):\nreturn 2\n---\n@tool run_shell\ncommand: x" }, py) as { text: string }).text;
		expect(mixed).not.toContain("ready to send");
		// cd49f011-s1 t08 (2 calls): old and new identical.
		const same = (editTexts({ path: "a.py", content: "    def f(self):\n        return 1\n---\n=======\n    def f(self):\n        return 1\n---\n@tool run_shell\ncommand: x" }, py) as { text: string }).text;
		expect(same).toContain("It is not ready to apply: its old and new text are the same, so it would change nothing in a.py: after =======, give the lines as they should be.");
	});
	it("keeps a file's own @tool lines editable", () => {
		const source = "Example:\n@tool read_file\npath: a.v\n@end\n";
		expect(editTexts({ path: "notes.md", content: "@tool read_file\n=======\n@tool read_file\nfrom: 1" }, source)).toMatchObject({ ok: true });
	});
});

describe("a generated bench section", () => {
	it("may not call $finish or $stop, except in strings and comments", () => {
		expect(sectionProblem("tick;\ncheck(\"q\", q, 1);\n$finish;", "", "tb.v")).toContain("may not call $finish");
		expect(sectionProblem("tick; $stop;", "", "tb.v")).toContain("may not call $stop");
		expect(sectionProblem("tick; // then $finish\n$display(\"no $finish here\");\ncheck(\"q\", q, 1);", "", "tb.v")).toBeUndefined();
	});
});

describe("RepairStall cue for a generated bench", () => {
	for (const ja of [false, true]) it(`points edit_text failures at tb_checks, not line ranges (${ja ? "JA" : "EN"})`, async () => {
		const root = await fs.mkdtemp(path.join(os.tmpdir(), "stall-"));
		try {
			await fs.writeFile(path.join(root, "tb.v"), "module tb;\ninitial begin\n// ---- CHECKS BEGIN ----\ntick;\n// ---- CHECKS END ----\n$finish;\nend\nendmodule\n");
			const stall = new RepairStall(root, new Set(["read_file", "edit_text", "replace_lines", "tb_checks", "run_sim"]), ja);
			const args = { path: "tb.v", content: "tick;\ntock;" };
			const fail = "edit_text needs the text to find, then a line =======, then the new text, after the --- line. Nothing changed.";
			let note;
			for (let i = 0; i < 5 && !note?.text; i++) note = stall.after("edit_text", args, false, fail);
			expect(note?.text).toContain(ja ? "tb_checks path: tb.v で CHECKS の間をまとめて書き直してください" : "rewrite its CHECKS section with tb_checks path: tb.v");
			expect(note?.text).not.toContain("replace_lines");
		} finally { await fs.rm(root, { recursive: true, force: true }); }
	});
});
