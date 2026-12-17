import { describe, expect, test } from "vitest";
import { agentText } from "./i18n.ts";

describe("agentText", () => {
	test("English returns the input unchanged", () => {
		expect(agentText("Read a text file, with line numbers.", "en")).toBe("Read a text file, with line numbers.");
	});
	test("Japanese translates a tool summary and a skill description", () => {
		expect(agentText("Compile Verilog files and report errors.", "ja")).toBe("Verilog ファイルをコンパイルし、エラーを報告します。");
		expect(agentText("Load before writing a state machine, a counter or any reset logic.", "ja")).toContain("ステートマシン");
	});
	test("unknown text passes through unchanged in Japanese", () => {
		expect(agentText("My own custom skill", "ja")).toBe("My own custom skill");
	});
});
