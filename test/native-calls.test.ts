import { describe, expect, it } from "vitest";
import { recoverNativeCall } from "../src/native-calls.ts";
import { parseReply } from "../src/protocol.ts";

function callOf(text: string) {
	const parsed = parseReply(recoverNativeCall(text).text);
	return parsed.kind === "call" ? parsed.call : undefined;
}

const verilog = "module inv(input logic a, output logic y);\n  assign y = {~a};\nendmodule\n";

describe("native tool-call formats of other model families", () => {
	it("Qwen / Hermes <tool_call> JSON", () => {
		const text = `I'll read it.\n<tool_call>\n{"name": "read_file", "arguments": {"path": "rtl/a.sv"}}\n</tool_call>`;
		expect(recoverNativeCall(text).source).toBe("hermes");
		expect(callOf(text)).toMatchObject({ name: "read_file", args: { path: "rtl/a.sv" } });
	});

	it("Qwen3-Coder XML function/parameter style keeps file text exact", () => {
		const text = `<tool_call>\n<function=write_file>\n<parameter=path>\nrtl/inv.sv\n</parameter>\n<parameter=content>\n${verilog}</parameter>\n</function>\n</tool_call>`;
		expect(recoverNativeCall(text).source).toBe("qwen-xml");
		const call = callOf(text);
		expect(call).toMatchObject({ name: "write_file", args: { path: "rtl/inv.sv" } });
		expect(call?.body).toBe(verilog);
	});

	it("Qwen3-Coder XML with a missing </function> still runs when </tool_call> closes it", () => {
		const text = "<tool_call>\n<function=read_file>\n<parameter=path>\nrtl/a.sv\n</parameter>\n</tool_call>";
		expect(recoverNativeCall(text).source).toBe("qwen-xml");
		expect(callOf(text)).toMatchObject({ name: "read_file", args: { path: "rtl/a.sv" } });
	});

	it("Qwen3-Coder XML with a missing </parameter> keeps the value up to the next tag", () => {
		expect(callOf("<tool_call>\n<function=read_file>\n<parameter=path>\nrtl/a.sv\n</function>\n</tool_call>")).toMatchObject({ name: "read_file", args: { path: "rtl/a.sv" } });
		const two = callOf("<tool_call>\n<function=replace_lines>\n<parameter=path>\nrtl/a.sv\n<parameter=from>\n3\n</parameter>\n<parameter=to>\n4\n</parameter>\n<parameter=content>\nassign y = a;\n</parameter>\n</function>\n</tool_call>");
		expect(two).toMatchObject({ name: "replace_lines", args: { path: "rtl/a.sv", from: "3", to: "4" } });
		expect(two?.body).toBe("assign y = a;\n");
	});

	it("never runs a Qwen3-Coder call cut off before any closing tag", () => {
		const text = "<tool_call>\n<function=write_file>\n<parameter=path>\nrtl/inv.sv\n</parameter>\n<parameter=content>\nmodule inv(input logic a,";
		expect(recoverNativeCall(text).source).toBeUndefined();
		expect(callOf(text)).toBeUndefined();
	});

	it("Mistral [TOOL_CALLS] JSON array and NAME[ARGS] forms", () => {
		expect(callOf(`[TOOL_CALLS][{"name": "compile", "arguments": {"files": "rtl/a.sv sim/tb.sv"}}]`)).toMatchObject({ name: "compile", args: { files: "rtl/a.sv sim/tb.sv" } });
		expect(callOf(`[TOOL_CALLS]read_file[ARGS]{"path": "rtl/a.sv"}`)).toMatchObject({ name: "read_file", args: { path: "rtl/a.sv" } });
	});

	it("Llama 3.x python_tag and bare JSON with parameters", () => {
		expect(callOf(`<|python_tag|>{"name": "read_file", "parameters": {"path": "rtl/a.sv"}}<|eom_id|>`)).toMatchObject({ name: "read_file", args: { path: "rtl/a.sv" } });
		expect(callOf(`{"name": "read_file", "parameters": {"path": "rtl/a.sv"}}`)).toMatchObject({ name: "read_file", args: { path: "rtl/a.sv" } });
	});

	it("DeepSeek tool-call tokens with fenced JSON", () => {
		const text = "<｜tool▁calls▁begin｜><｜tool▁call▁begin｜>function<｜tool▁sep｜>read_file\n```json\n{\"path\": \"rtl/a.sv\"}\n```<｜tool▁call▁end｜><｜tool▁calls▁end｜>";
		expect(callOf(text)).toMatchObject({ name: "read_file", args: { path: "rtl/a.sv" } });
	});

	it("gpt-oss Harmony still works through the shared entry point", () => {
		expect(callOf(`<|channel|>commentary to=functions.read_file <|constrain|>json<|message|>{"path":"rtl/a.sv"}<|call|>`)).toMatchObject({ name: "read_file" });
	});

	it("does not treat ordinary JSON answers or prose as calls", () => {
		for (const text of [`{"name": "counter", "width": 4}`, `Here is the config:\n{"name": "x", "arguments": 3}`, "The design passes; no more changes are needed."]) {
			expect(recoverNativeCall(text)).toEqual({ text });
		}
	});

	it("never overrides a proper @tool block", () => {
		const text = "@tool read_file\npath: a.sv\n@end\n<tool_call>{\"name\":\"write_file\",\"arguments\":{}}</tool_call>";
		expect(recoverNativeCall(text)).toEqual({ text });
	});

	it("REL2-QA10: never takes a native call from the reasoning when the reply is empty", () => {
		expect(recoverNativeCall("")).toEqual({ text: "" });
		expect(recoverNativeCall("").source).toBeUndefined();
	});
});

it("reads a Qwen call closed by </NAME> with <key>value</key> arguments", () => {
	const text = `<tool_call>\n<function=run_shell>\n<command>cd /home/u/vv && python3 -c "import json;print(1)" | head -120</command>\n</run_shell>`;
	const recovered = recoverNativeCall(text);
	expect(recovered.source).toBe("qwen-xml");
	expect(parseReply(recovered.text)).toMatchObject({ kind: "call", call: { name: "run_shell", args: { command: 'cd /home/u/vv && python3 -c "import json;print(1)" | head -120' } } });
});

describe("native edit_text arguments (Daily H1.2)", () => {
	const run = async (argsJson: string) => {
		const { nativeCallText, checkCall } = await import("../src/model.ts");
		const { editText, editTexts } = await import("../src/tools/edit_text.ts");
		const parsed = parseReply(nativeCallText("edit_text", argsJson));
		if (parsed.kind !== "call") throw new Error("not a call");
		const checked = checkCall(parsed.call, [editText]);
		if (!checked.ok) throw new Error(checked.problem);
		return editTexts(checked.args);
	};
	it("keeps multi-line old_text and new_text apart instead of flattening one of them", async () => {
		expect(await run(JSON.stringify({ path: "a.v", old_text: "input wire en,\noutput q", new_text: "input wire en,\ninput wire clear,\noutput q" })))
			.toEqual({ ok: true, oldText: "input wire en,\noutput q", newText: "input wire en,\ninput wire clear,\noutput q" });
	});
	it("handles a one-line old_text, an empty new_text, and the Hermes wrapper", async () => {
		expect(await run(JSON.stringify({ path: "a.v", old_text: "wire x;", new_text: "wire x;\nwire y;" }))).toEqual({ ok: true, oldText: "wire x;", newText: "wire x;\nwire y;" });
		expect(await run(JSON.stringify({ path: "a.v", old_text: "wire x;\nwire y;", new_text: "" }))).toEqual({ ok: true, oldText: "wire x;\nwire y;", newText: "" });
		const hermes = recoverNativeCall('<tool_call>{"name":"edit_text","arguments":{"path":"a.v","old_text":"a\\nb","new_text":"c\\nd"}}</tool_call>');
		expect(hermes.source).toBe("hermes");
		expect(hermes.text).toContain("a\nb\n=======\nc\nd");
	});
});

describe("native edit_text arguments: no inferred deletion (Codex CR-01)", () => {
	const text = async (name: string, args: Record<string, unknown>) => (await import("../src/model.ts")).nativeCallText(name, JSON.stringify(args));
	it("does not turn a missing new_text into an empty replacement", async () => {
		const { editTexts } = await import("../src/tools/edit_text.ts");
		const parsed = parseReply(await text("edit_text", { path: "a.v", old_text: "wire x;\nwire y;" }));
		if (parsed.kind !== "call") throw new Error("not a call");
		const args = { ...parsed.call.args, ...(parsed.call.body !== undefined ? { content: parsed.call.body } : {}) };
		expect(editTexts(args).ok).toBe(false);
		expect(editTexts({ path: "a.v", old_text: "wire x;" }).ok).toBe(false);
	});
	it("keeps an indented separator line in old_text out of the body, and leaves other tools alone", async () => {
		expect(await text("edit_text", { path: "a.v", old_text: "a\n  =======  \nb", new_text: "c" })).not.toContain("a\n  =======  \nb\n=======\nc");
		expect(await text("write_file", { path: "a.v", old_text: "a\nb", new_text: "c\nd" })).not.toContain("=======");
	});
	it("never proposes an edit from an edit_text whose old and new text cannot be kept apart (Codex CR-01, review 2)", async () => {
		const { nativeCallText, checkCall } = await import("../src/model.ts");
		const { editText, editTexts } = await import("../src/tools/edit_text.ts");
		const source = "a\nx\nb\ny\n";
		const through = (args: Record<string, unknown>) => {
			const parsed = parseReply(nativeCallText("edit_text", JSON.stringify(args)));
			if (parsed.kind !== "call") throw new Error("not a call");
			const checked = checkCall(parsed.call, [editText]);
			return checked.ok ? editTexts(checked.args, source) : { ok: false as const, text: checked.problem };
		};
		for (const sep of ["=======", "  =======  ", "========="]) {
			expect(through({ path: "a.v", old_text: `a\n${sep}\nb`, new_text: "c" }).ok).toBe(false);
			expect(through({ path: "a.v", old_text: `a\n${sep}\nb` }).ok).toBe(false);
		}
		// A bare --- line in a lone old_text is not read as the old/new split either.
		expect(through({ path: "a.v", old_text: "x\n---\ny" }).ok).toBe(false);
		expect(through({ path: "a.v", new_text: "c\nd" }).ok).toBe(false);
		// An explicit empty replacement still deletes.
		expect(through({ path: "a.v", old_text: "a\nx", new_text: "" })).toEqual({ ok: true, oldText: "a\nx", newText: "" });
	});
});
