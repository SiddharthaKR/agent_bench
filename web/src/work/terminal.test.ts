import { describe, expect, it } from "vitest";
import { appendTerminalLines, historyStep } from "./terminal.ts";

describe("terminal helpers", () => {
	it("navigates command history with up and down arrows while preserving draft", () => {
		const history = ["ls", "make sim"];
		const up1 = historyStep(history, -1, "", "echo ");
		expect(up1).toEqual({ index: 1, value: "make sim", draft: "echo " });
		const up2 = historyStep(history, up1.index, up1.draft, up1.value);
		expect(up2).toEqual({ index: 0, value: "ls", draft: "echo " });
		const down1 = historyStep(history, up2.index, up2.draft, up2.value, "down");
		expect(down1).toEqual({ index: 1, value: "make sim", draft: "echo " });
		const down2 = historyStep(history, down1.index, down1.draft, down1.value, "down");
		expect(down2).toEqual({ index: -1, value: "echo ", draft: "echo " });
	});

	it("caps terminal output at 2000 lines", () => {
		const lines = appendTerminalLines([], "stdout", Array.from({ length: 2050 }, (_, i) => `line ${i}`).join("\n"));
		expect(lines).toHaveLength(2000);
		expect(lines[0]).toEqual({ stream: "stdout", text: "line 50" });
		expect(lines[1999]).toEqual({ stream: "stdout", text: "line 2049" });
	});
});
