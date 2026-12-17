import { describe, expect, it } from "vitest";
import {
	countPanes,
	extractLastLines,
	initialTerminalLayout,
	mapTerminalShortcut,
	pointerAction,
	reduceTerminalLayout,
} from "./pty-layout.ts";

describe("terminal split-layout reducer", () => {
	it("splits right and down, enforces the 4-pane cap, and closes panes cleanly", () => {
		let state = initialTerminalLayout();
		state = reduceTerminalLayout(state, {
			type: "openTab",
			tabId: "t1",
			paneId: "p1",
			shellId: "s1",
			titleBase: "bash",
		});
		expect(state.tabs).toHaveLength(1);
		expect(state.tabs[0]!.title).toBe("bash 1");
		expect(countPanes(state.tabs[0]!.root)).toBe(1);

		state = reduceTerminalLayout(state, {
			type: "splitPane",
			tabId: "t1",
			paneId: "p1",
			direction: "right",
			newPaneId: "p2",
			newShellId: "s2",
			splitId: "sp1",
		});
		expect(countPanes(state.tabs[0]!.root)).toBe(2);
		expect(state.tabs[0]!.activePaneId).toBe("p2");

		state = reduceTerminalLayout(state, {
			type: "splitPane",
			tabId: "t1",
			paneId: "p2",
			direction: "down",
			newPaneId: "p3",
			newShellId: "s3",
			splitId: "sp2",
		});
		state = reduceTerminalLayout(state, {
			type: "splitPane",
			tabId: "t1",
			paneId: "p1",
			direction: "down",
			newPaneId: "p4",
			newShellId: "s4",
			splitId: "sp3",
		});
		expect(countPanes(state.tabs[0]!.root)).toBe(4);

		// 5th pane is rejected
		const beforeCap = state;
		state = reduceTerminalLayout(state, {
			type: "splitPane",
			tabId: "t1",
			paneId: "p4",
			direction: "right",
			newPaneId: "p5",
			newShellId: "s5",
			splitId: "sp4",
		});
		expect(state).toBe(beforeCap);
		expect(countPanes(state.tabs[0]!.root)).toBe(4);

		// Close active pane (p4) -> promotes p1 and focuses it
		state = reduceTerminalLayout(state, { type: "closePane", tabId: "t1", paneId: "p4" });
		expect(countPanes(state.tabs[0]!.root)).toBe(3);
		expect(state.tabs[0]!.activePaneId).toBe("p1");
	});

	it("moves focus across split panes with arrow directions", () => {
		let state = initialTerminalLayout();
		state = reduceTerminalLayout(state, { type: "openTab", tabId: "t1", paneId: "p1", shellId: "s1", titleBase: "bash" });
		state = reduceTerminalLayout(state, { type: "splitPane", tabId: "t1", paneId: "p1", direction: "right", newPaneId: "p2", newShellId: "s2", splitId: "sp1" });
		state = reduceTerminalLayout(state, { type: "splitPane", tabId: "t1", paneId: "p2", direction: "down", newPaneId: "p3", newShellId: "s3", splitId: "sp2" });
		// Layout: left=p1, top-right=p2, bottom-right=p3 (active=p3)
		expect(state.tabs[0]!.activePaneId).toBe("p3");

		state = reduceTerminalLayout(state, { type: "moveFocus", tabId: "t1", direction: "up" });
		expect(state.tabs[0]!.activePaneId).toBe("p2");

		state = reduceTerminalLayout(state, { type: "moveFocus", tabId: "t1", direction: "left" });
		expect(state.tabs[0]!.activePaneId).toBe("p1");

		state = reduceTerminalLayout(state, { type: "moveFocus", tabId: "t1", direction: "right" });
		expect(["p2", "p3"]).toContain(state.tabs[0]!.activePaneId);
	});

	it("drops dead shells from a saved layout", () => {
		let state = initialTerminalLayout();
		state = reduceTerminalLayout(state, { type: "openTab", tabId: "t1", paneId: "p1", shellId: "s1", titleBase: "bash" });
		state = reduceTerminalLayout(state, { type: "splitPane", tabId: "t1", paneId: "p1", direction: "right", newPaneId: "p2", newShellId: "s2", splitId: "sp1" });
		state = reduceTerminalLayout(state, { type: "openTab", tabId: "t2", paneId: "p3", shellId: "s3", titleBase: "bash" });

		// Only s1 is still alive on the server
		state = reduceTerminalLayout(state, { type: "pruneDeadShells", liveShellIds: new Set(["s1"]) });
		expect(state.tabs).toHaveLength(1);
		expect(state.tabs[0]!.id).toBe("t1");
		expect(countPanes(state.tabs[0]!.root)).toBe(1);
		expect(state.tabs[0]!.activePaneId).toBe("p1");
		expect(state.activeTabId).toBe("t1");
	});
});

describe("terminal keyboard shortcut mapping", () => {
	it("maps Ctrl+Shift shortcuts and ignores plain Ctrl+C", () => {
		expect(mapTerminalShortcut({ ctrlKey: true, shiftKey: true, key: "%", code: "Digit5" })).toBe("split-right");
		expect(mapTerminalShortcut({ ctrlKey: true, shiftKey: true, key: "5", code: "Digit5" })).toBe("split-right");
		expect(mapTerminalShortcut({ ctrlKey: true, shiftKey: true, key: '"', code: "Quote" })).toBe("split-down");
		expect(mapTerminalShortcut({ ctrlKey: true, shiftKey: true, key: "ArrowLeft" })).toBe("focus-left");
		expect(mapTerminalShortcut({ ctrlKey: true, shiftKey: true, key: "ArrowRight" })).toBe("focus-right");
		expect(mapTerminalShortcut({ ctrlKey: true, shiftKey: true, key: "ArrowUp" })).toBe("focus-up");
		expect(mapTerminalShortcut({ ctrlKey: true, shiftKey: true, key: "ArrowDown" })).toBe("focus-down");
		expect(mapTerminalShortcut({ ctrlKey: true, shiftKey: true, key: "W" })).toBe("close-pane");
		expect(mapTerminalShortcut({ ctrlKey: true, shiftKey: true, key: "C" })).toBe("copy");
		expect(mapTerminalShortcut({ ctrlKey: true, shiftKey: true, key: "V" })).toBe("paste");
		expect(mapTerminalShortcut({ ctrlKey: true, shiftKey: false, key: "c" })).toBeNull();
	});

	it("copies on plain Ctrl+C only while text is selected, so Ctrl+C still interrupts otherwise", () => {
		expect(mapTerminalShortcut({ ctrlKey: true, shiftKey: false, key: "c" }, true)).toBe("copy");
		expect(mapTerminalShortcut({ ctrlKey: true, shiftKey: false, key: "C" }, true)).toBe("copy");
		expect(mapTerminalShortcut({ ctrlKey: true, shiftKey: false, key: "c" }, false)).toBeNull();
		expect(mapTerminalShortcut({ ctrlKey: true, shiftKey: false, altKey: true, key: "c" }, true)).toBeNull();
		expect(mapTerminalShortcut({ ctrlKey: true, shiftKey: true, key: "C" }, false)).toBe("copy");
	});

	it("right-click copies a selection and pastes when nothing is selected", () => {
		expect(pointerAction(true)).toBe("copy");
		expect(pointerAction(false)).toBe("paste");
	});
});

describe("extractLastLines", () => {
	it("extracts at most the last 60 non-trailing-blank lines as a quoted block", () => {
		const lines = Array.from({ length: 80 }, (_, i) => `line ${i + 1}`);
		lines.push("", "   ");
		const quoted = extractLastLines(lines, 60);
		const outLines = quoted.split("\n");
		expect(outLines).toHaveLength(60);
		expect(outLines[0]).toBe("> line 21");
		expect(outLines[59]).toBe("> line 80");
	});

	it("returns empty string when all lines are blank", () => {
		expect(extractLastLines(["", "  "])).toBe("");
	});
});

describe("terminalQuote", () => {
	const lines = Array.from({ length: 100 }, (_, i) => `line ${i + 1}`);
	it("quotes only the selected text when there is a selection", async () => {
		const { terminalQuote } = await import("./pty-layout.ts");
		expect(terminalQuote("error: x undefined\n  at top.v:12\n", lines)).toBe("> error: x undefined\n>   at top.v:12");
	});
	it("falls back to the last 60 lines when nothing (or only blanks) is selected", async () => {
		const { terminalQuote } = await import("./pty-layout.ts");
		for (const selection of ["", "   \n "]) {
			const quoted = terminalQuote(selection, lines);
			expect(quoted.split("\n")).toHaveLength(60);
			expect(quoted.startsWith("> line 41")).toBe(true);
		}
	});
});
