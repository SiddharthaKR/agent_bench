import { describe, it, expect } from "vitest";
import {
	INVALID_CALL,
	parseReply,
	renderCall,
	renderResult,
	renderToolHelp,
} from "../src/protocol.ts";
import type { ParsedReply, ToolHelp } from "../src/types.ts";

function callOf(reply: ParsedReply) {
	if (reply.kind !== "call") throw new Error(`expected call, got ${reply.kind}`);
	return reply;
}

describe("parseReply", () => {
	it("returns a final answer when there is no tool", () => {
		expect(parseReply("  All done.\nThe file is saved.  ")).toEqual({
			kind: "final",
			text: "All done.\nThe file is saved.",
		});
	});

	it("parses a call without a body", () => {
		const r = callOf(parseReply("@tool read_file\npath: rtl/gain.v\n@end"));
		expect(r.call).toEqual({ name: "read_file", args: { path: "rtl/gain.v" } });
		expect("body" in r.call).toBe(false);
		expect(r.notes).toBe("");
	});

	it("keeps the body verbatim", () => {
		const text = [
			"@tool write_file",
			"path: a.v",
			"---",
			"module a;",
			"",
			"\tassign x = y; // note: colon",
			"---",
			"  indented",
			"endmodule",
			"@end",
		].join("\n");
		const r = callOf(parseReply(text));
		expect(r.call.args).toEqual({ path: "a.v" });
		expect(r.call.body).toBe(
			"module a;\n\n\tassign x = y; // note: colon\n---\n  indented\nendmodule",
		);
	});

	it("splits header at the first colon and trims", () => {
		const r = callOf(parseReply("@tool t\n  url :  http://x:80/a  \n@end"));
		expect(r.call.args).toEqual({ url: "http://x:80/a" });
	});

	it("last duplicate key wins", () => {
		const r = callOf(parseReply("@tool t\na: 1\na: 2\n@end"));
		expect(r.call.args).toEqual({ a: "2" });
	});

	it("accepts a missing @end", () => {
		const r = callOf(parseReply("@tool write_file\npath: a.txt\n---\nline1\nline2\n"));
		expect(r.call.body).toBe("line1\nline2");
	});

	it("accepts a missing @end with no trailing newline", () => {
		const r = callOf(parseReply("@tool write_file\npath: a.txt\n---\nline1\nline2"));
		expect(r.call.body).toBe("line1\nline2");
	});

	it("handles CRLF input", () => {
		const r = callOf(parseReply("@tool write_file\r\npath: a.txt\r\n---\r\nx\r\ny\r\n@end\r\n"));
		expect(r.call.args).toEqual({ path: "a.txt" });
		expect(r.call.body).toBe("x\ny");
	});

	it("accepts the `@tool: name` variant", () => {
		expect(callOf(parseReply("@tool: list_files\n@end")).call.name).toBe("list_files");
		expect(callOf(parseReply("@tool   list_files")).call.name).toBe("list_files");
	});

	it("returns notes written before the call", () => {
		const r = callOf(parseReply("I will save the file now.\n\n@tool write_file\npath: a\n---\nx\n@end"));
		expect(r.notes).toBe("I will save the file now.");
	});

	it("drops a code fence opener at the end of the notes", () => {
		const r = callOf(parseReply("Saving.\n```text\n@tool read_file\npath: a\n@end\n```"));
		expect(r.notes).toBe("Saving.");
		expect(r.call.name).toBe("read_file");
	});

	it("unwraps a fenced body", () => {
		const r = callOf(parseReply("@tool write_file\npath: a.v\n---\n```verilog\nmodule a;\nendmodule\n```\n@end"));
		expect(r.call.body).toBe("module a;\nendmodule");
	});

	it("unwraps a fenced body when @end is missing", () => {
		const r = callOf(parseReply("@tool write_file\npath: a.v\n---\n```\nmodule a;\n```\n"));
		expect(r.call.body).toBe("module a;");
	});

	it("drops a stray closing fence", () => {
		const r = callOf(parseReply("@tool write_file\npath: a.v\n---\nmodule a;\nendmodule\n```\n"));
		expect(r.call.body).toBe("module a;\nendmodule");
	});

	it("drops a separator line the model repeated at the end of the body", () => {
		const r = callOf(parseReply("@tool write_file\npath: a.v\n---\nmodule a;\nendmodule\n---\n@end"));
		expect(r.call.body).toBe("module a;\nendmodule");
	});

	it("ignores text after @end", () => {
		const r = callOf(parseReply("@tool read_file\npath: a\n@end\nSome chatter\n@tool other\n@end"));
		expect(r.call.name).toBe("read_file");
		expect(r.call.args).toEqual({ path: "a" });
	});

	it("treats a second @tool line in the body as text", () => {
		const r = callOf(parseReply("@tool write_file\npath: a\n---\n@tool x\nmore\n@end"));
		expect(r.call.body).toBe("@tool x\nmore");
	});

	it("keeps an empty body as an empty string", () => {
		const r = callOf(parseReply("@tool write_file\npath: a\n---\n@end"));
		expect(r.call.body).toBe("");
	});

	it("is malformed when the name is missing", () => {
		expect(parseReply("Hmm.\n@tool\npath: a\n@end")).toEqual({
			kind: "malformed",
			notes: "Hmm.",
			problem: "The @tool line has no tool name.",
		});
	});

	it("is malformed when the name is invalid", () => {
		expect(parseReply("@tool read-file\n@end").kind).toBe("malformed");
	});

	it("accepts a colonless one-word argument line", () => {
		expect(parseReply("@tool tb_skeleton\ndesign rtl/a.sv\npath sim/tb.sv\n@end")).toEqual({
			kind: "call",
			notes: "",
			call: { name: "tb_skeleton", args: { design: "rtl/a.sv", path: "sim/tb.sv" } },
		});
	});

	it("is malformed when a header line has no colon", () => {
		expect(parseReply("@tool read_file\nnot a pair\n@end")).toEqual({
			kind: "malformed",
			notes: "",
			problem: 'Line "not a pair" is not "key: value".',
		});
	});

	it("is malformed when a key is bad", () => {
		expect(parseReply("@tool t\nbad key: 1\n@end").kind).toBe("malformed");
	});

	it("does not treat @tool in the middle of a sentence as a call", () => {
		const r = parseReply("You can write @tool name to call something.");
		expect(r.kind).toBe("final");
	});

	it("does not treat @tools as a call", () => {
		expect(parseReply("@tools are listed above").kind).toBe("final");
	});

	it("ends the call at @end even when the model runs on after it on the same line (gpt-oss)", () => {
		const r = callOf(parseReply("@tool read_file\npath: rtl/counter.sv\n@endHere is the content of **rtl/counter.sv**:\n```\nmodule counter;\n```"));
		expect(r.call).toEqual({ name: "read_file", args: { path: "rtl/counter.sv" } });
		const w = callOf(parseReply("@tool write_file\npath: rtl/inv.sv\n---\nmodule inv;\nendmodule\n@endThe file is written."));
		expect(w.call).toEqual({ name: "write_file", args: { path: "rtl/inv.sv" }, body: "module inv;\nendmodule" });
	});
	// R6.2: 58 of 62 protocol-invalid calls were a file written without the --- line (inline "text:" or straight after path).
	it("takes the text after the arguments as the body when --- is missing and @end closes the call", () => {
		const inline = callOf(parseReply("@tool write_file\npath: rtl/m.sv\ntext: module m #(\n    parameter int W = 8\n) (input logic clk);\nendmodule\n@end"));
		expect(inline.call).toEqual({ name: "write_file", args: { path: "rtl/m.sv" }, body: "module m #(\n    parameter int W = 8\n) (input logic clk);\nendmodule" });
		const bare = callOf(parseReply("@tool write_file\npath: rtl/m.sv\nmodule m #(\n    input logic clk\n);\nendmodule\n@end"));
		expect(bare.call).toEqual({ name: "write_file", args: { path: "rtl/m.sv" }, body: "module m #(\n    input logic clk\n);\nendmodule" });
	});

	// Daily H1, RFSoC board t05 (b711-s2): "files a.sv b.sv" without the colon was refused four times in a row.
	it("reads a missing colon before a list of file paths", () => {
		const call = callOf(parseReply("@tool run_sim\nfiles boards/ip/x/sim_1/tb_x.sv boards/ip/x/sources_1/x.sv\n@end"));
		expect(call.call).toEqual({ name: "run_sim", args: { files: "boards/ip/x/sim_1/tb_x.sv boards/ip/x/sources_1/x.sv" } });
		// Words that are not paths stay an error, or a body after other arguments.
		expect(parseReply("@tool run_sim\nfiles the testbench and design\n@end")).toMatchObject({ kind: "malformed" });
		// Codex CR-07: only a files line is recovered; a file body that starts with path-like words keeps its first line.
		const body = callOf(parseReply("@tool write_file\npath: rtl/m.sv\ninclude a.v b.v\nmodule m; endmodule\n@end"));
		expect(body.call).toEqual({ name: "write_file", args: { path: "rtl/m.sv" }, body: "include a.v b.v\nmodule m; endmodule" });
		const files = callOf(parseReply("@tool write_file\npath: notes.txt\nfiles a.v b.v\nsecond line\n@end"));
		expect(files.call).toEqual({ name: "write_file", args: { path: "notes.txt" }, body: "files a.v b.v\nsecond line" });
	});
	it("still rejects a non key: value line when nothing closes the call", () => {
		expect(parseReply("@tool write_file\npath: rtl/m.sv\nmodule m #(\n    parameter int W = 8")).toMatchObject({ kind: "malformed", problem: expect.stringContaining("is not \"key: value\"") });
	});

	it("does not treat a stray word on a read call as a body: other tools still fail at the tool check", () => {
		expect(parseReply("@tool read_file\npath: rtl/m.sv\nplease\nthanks now\n@end")).toMatchObject({ kind: "call", call: { body: "please\nthanks now" } });
	});
});

describe("renderCall", () => {
	it("round-trips a call without a body", () => {
		const call = { name: "read_file", args: { path: "a/b.v", start: "3" } };
		const text = renderCall(call);
		expect(text).toBe("@tool read_file\npath: a/b.v\nstart: 3\n@end");
		const r = callOf(parseReply(text));
		expect(r.call).toEqual(call);
	});

	it("round-trips a call with a body", () => {
		const call = { name: "write_file", args: { path: "a.v" }, body: "a\n\n  b: c\n---\nd" };
		const r = callOf(parseReply(renderCall(call)));
		expect(r.call).toEqual(call);
	});

	it("round-trips a body that ends in a newline", () => {
		const call = { name: "write_file", args: { path: "a.v" }, body: "a\n" };
		const r = callOf(parseReply(renderCall(call)));
		expect(r.call.body).toBe("a\n");
	});

	it("round-trips an empty body", () => {
		const call = { name: "write_file", args: {}, body: "" };
		const r = callOf(parseReply(renderCall(call)));
		expect(r.call).toEqual(call);
	});
});

describe("renderResult", () => {
	it("renders ok", () => {
		expect(renderResult("read_file", true, "hello\n\n")).toBe("@result read_file ok\nhello");
	});

	it("renders error", () => {
		expect(renderResult("read_file", false, "no such file")).toBe("@result read_file error\nno such file");
	});

	it("renders only the first line for empty text", () => {
		expect(renderResult("write_file", true, "  \n")).toBe("@result write_file ok");
		expect(renderResult("write_file", false, "")).toBe("@result write_file error");
	});
});

describe("renderToolHelp", () => {
	const tools: ToolHelp[] = [
		{
			name: "write_file",
			summary: "Create or overwrite a file.",
			args: [{ name: "path", type: "string", required: true, help: "file path in the project" }],
			body: { help: "the full file content" },
		},
		{
			name: "read_file",
			summary: "Read a file.",
			args: [
				{ name: "path", type: "string", required: true, help: "file path" },
				{ name: "start", type: "number", required: false, help: "first line" },
			],
		},
	];

	it("lists tools, marks required args and mentions the body", () => {
		const help = renderToolHelp(tools);
		expect(help).toContain("- write_file: Create or overwrite a file.");
		expect(help).toContain("- read_file: Read a file.");
		expect(help).toContain("    path (required, text): file path in the project");
		expect(help).toContain("    start (optional, number): first line");
		expect(help).toContain("    then a --- line and the full file content");
		// One example without text and one with, built from the real tools' own argument names.
		expect(help).toContain("@tool read_file\npath: <path>\n@end");
		expect(help).toContain("@tool write_file\npath: <path>\n---\nfirst line\nsecond line\n@end");
		expect(help).toContain("Replace each <name> with a real value from your task");
		expect(help).toContain("Tools:");
	});

	it("keeps the order: instructions, examples, rules, tools", () => {
		const help = renderToolHelp(tools);
		const order = ["One tool per reply", "@tool read_file", "@tool write_file", "no code fence", "no @tool block", "Tools:"];
		const positions = order.map((s) => help.indexOf(s));
		expect(positions.every((p) => p >= 0)).toBe(true);
		expect([...positions].sort((a, b) => a - b)).toEqual(positions);
	});

	// REL3-A6 harness 4: in l-oss10 and l-oss11 the review worker's first call was "read_file path: notes.txt", copied from
	// this example, and its review then never read the candidate. No example may name a file, of any type, for any first tool.
	it.each([
		["a reading tool first", [tools[1]!, tools[0]!]],
		["a writing tool first", [tools[0]!, tools[1]!]],
		["numeric required arguments", [{ name: "replace_lines", summary: "Replace lines.", args: [{ name: "path", type: "string", required: true, help: "file" }, { name: "from", type: "number", required: true, help: "first line" }, { name: "to", type: "number", required: true, help: "last line" }], body: { help: "new lines" } }]],
		["a tool without required arguments", [{ name: "list_files", summary: "List files.", args: [{ name: "path", type: "string", required: false, help: "folder" }] }]],
	] as [string, ToolHelp[]][])("never shows a file or value the model could copy, with %s", (_name, list) => {
		const help = renderToolHelp(list);
		expect(help).not.toMatch(/notes\.txt|\.(?:sv|v|txt|md)\b/);
		for (const tool of list) for (const arg of tool.args.filter((a) => a.required)) expect(help).toContain(`\n${arg.name}: <${arg.name}>\n`);
		expect(help).not.toMatch(/\n(?:from|to): 1\n/);
		// The protocol itself is unchanged: one block per tool, a --- line only for text, and @end.
		expect(help).toMatch(/@tool \w+\n(?:\w+: <\w+>\n)*(?:---\nfirst line\nsecond line\n)?@end/);
	});

	it("stays short", () => {
		expect(renderToolHelp(tools).length).toBeLessThan(1200);
	});

	it("exports the invalid call name", () => {
		expect(INVALID_CALL).toBe("invalid_call");
	});
});
