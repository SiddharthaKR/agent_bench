import { describe, expect, it } from "vitest";
import { recoverHarmonyCall } from "../src/harmony.ts";
import { parseReply } from "../src/protocol.ts";

describe("gpt-oss (Harmony) tool-call recovery", () => {
	it("leaves a normal @tool reply untouched", () => {
		const text = "@tool read_file\npath: rtl/a.sv\n@end";
		expect(recoverHarmonyCall(text, "to=functions.write_file {\"path\":\"x\"}")).toEqual({ text });
	});

	it("converts raw Harmony call markup in the reply into an @tool block", () => {
		const text = "<|start|>assistant<|channel|>commentary to=functions.read_file <|constrain|>json<|message|>{\"path\":\"rtl/a.sv\"}<|call|>";
		const out = recoverHarmonyCall(text, "");
		expect(out.source).toBe("harmony-text");
		const parsed = parseReply(out.text);
		expect(parsed.kind).toBe("call");
		if (parsed.kind === "call") expect(parsed.call).toMatchObject({ name: "read_file", args: { path: "rtl/a.sv" } });
	});

	it("keeps file text with braces and newlines intact as the --- body", () => {
		const json = JSON.stringify({ path: "rtl/a.sv", content: "module a;\n  always @* begin y = {a, b}; end\nendmodule\n" });
		const out = recoverHarmonyCall(`commentary to=functions.write_file json ${json}`, "");
		const parsed = parseReply(out.text);
		expect(parsed.kind).toBe("call");
		if (parsed.kind === "call") {
			expect(parsed.call.name).toBe("write_file");
			expect(parsed.call.body).toBe("module a;\n  always @* begin y = {a, b}; end\nendmodule\n");
		}
	});

	it("unwraps a Harmony final-channel answer that leaked as markup", () => {
		expect(recoverHarmonyCall("<|channel|>final<|message|>All checks pass.<|end|>", "")).toEqual({ text: "All checks pass.", source: "harmony-final" });
	});

	it("uses a call from the reasoning only when the visible reply is empty", () => {
		const reasoning = "I should read the file first.\n@tool read_file\npath: rtl/a.sv\n@end";
		const out = recoverHarmonyCall("  ", reasoning);
		expect(out.source).toBe("reasoning-block");
		expect(parseReply(out.text).kind).toBe("call");
		expect(recoverHarmonyCall("Done: the design passes.", reasoning)).toEqual({ text: "Done: the design passes." });
	});

	it("uses a native call written in the reasoning when the reply is empty", () => {
		const out = recoverHarmonyCall("", "Need the file. to=functions.read_file {\"path\":\"rtl/a.sv\"}");
		expect(out.source).toBe("harmony-reasoning");
		expect(parseReply(out.text).kind).toBe("call");
	});

	it("ignores a reasoning @tool block that is followed by more thinking", () => {
		const reasoning = "@tool read_file\npath: rtl/a.sv\n@end\nActually, I already have it, so I am done.";
		expect(recoverHarmonyCall("", reasoning)).toEqual({ text: "" });
	});
});
