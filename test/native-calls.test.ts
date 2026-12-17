import { describe, expect, it } from "vitest";
import { recoverNativeCall } from "../src/native-calls.ts";
import { parseReply } from "../src/protocol.ts";

function callOf(text: string) {
	const parsed = parseReply(recoverNativeCall(text, "").text);
	return parsed.kind === "call" ? parsed.call : undefined;
}

const verilog = "module inv(input logic a, output logic y);\n  assign y = {~a};\nendmodule\n";

describe("native tool-call formats of other model families", () => {
	it("Qwen / Hermes <tool_call> JSON", () => {
		const text = `I'll read it.\n<tool_call>\n{"name": "read_file", "arguments": {"path": "rtl/a.sv"}}\n</tool_call>`;
		expect(recoverNativeCall(text, "").source).toBe("hermes");
		expect(callOf(text)).toMatchObject({ name: "read_file", args: { path: "rtl/a.sv" } });
	});

	it("Qwen3-Coder XML function/parameter style keeps file text exact", () => {
		const text = `<tool_call>\n<function=write_file>\n<parameter=path>\nrtl/inv.sv\n</parameter>\n<parameter=content>\n${verilog}</parameter>\n</function>\n</tool_call>`;
		expect(recoverNativeCall(text, "").source).toBe("qwen-xml");
		const call = callOf(text);
		expect(call).toMatchObject({ name: "write_file", args: { path: "rtl/inv.sv" } });
		expect(call?.body).toBe(verilog);
	});

	it("Qwen3-Coder XML with a missing </function> still runs when </tool_call> closes it", () => {
		const text = "<tool_call>\n<function=read_file>\n<parameter=path>\nrtl/a.sv\n</parameter>\n</tool_call>";
		expect(recoverNativeCall(text, "").source).toBe("qwen-xml");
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
		expect(recoverNativeCall(text, "").source).toBeUndefined();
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
			expect(recoverNativeCall(text, "")).toEqual({ text });
		}
	});

	it("never overrides a proper @tool block", () => {
		const text = "@tool read_file\npath: a.sv\n@end\n<tool_call>{\"name\":\"write_file\",\"arguments\":{}}</tool_call>";
		expect(recoverNativeCall(text, "")).toEqual({ text });
	});

	it("uses a native call found only in the reasoning when the reply is empty", () => {
		const out = recoverNativeCall("", `Let me look.\n<tool_call>{"name": "read_file", "arguments": {"path": "rtl/a.sv"}}</tool_call>`);
		expect(out.source).toBe("reasoning:hermes");
		expect(parseReply(out.text).kind).toBe("call");
	});
});

it("reads a Qwen call closed by </NAME> with <key>value</key> arguments", () => {
	const text = `<tool_call>\n<function=run_shell>\n<command>cd /home/u/vv && python3 -c "import json;print(1)" | head -120</command>\n</run_shell>`;
	const recovered = recoverNativeCall(text, "");
	expect(recovered.source).toBe("qwen-xml");
	expect(parseReply(recovered.text)).toMatchObject({ kind: "call", call: { name: "run_shell", args: { command: 'cd /home/u/vv && python3 -c "import json;print(1)" | head -120' } } });
});
