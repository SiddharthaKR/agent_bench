import { describe, expect, it } from "vitest";
import { appendSelectionDraft, extractSelection, formatSelectionDraft, type EditorSelection } from "./editor-selection.ts";

describe("extractSelection", () => {
	const makeDoc = (text: string) => {
		const lines = text.split("\n");
		const offsets: number[] = [];
		let pos = 0;
		for (const line of lines) {
			offsets.push(pos);
			pos += line.length + 1;
		}
		return {
			lineAt(p: number) {
				let idx = 0;
				for (let i = 0; i < offsets.length; i++) {
					if (offsets[i]! <= p) idx = i;
				}
				return { number: idx + 1, from: offsets[idx]! };
			},
			sliceString(from: number, to: number) {
				return text.slice(from, to);
			},
		};
	};

	it("returns null when selection is empty", () => {
		const doc = makeDoc("module top;\nendmodule\n");
		expect(extractSelection("src/top.v", doc, 4, 4)).toBeNull();
	});

	it("computes single-line range and selected text", () => {
		const doc = makeDoc("line 1\nreset <= 1'b0;\nline 3\n");
		const start = "line 1\n".length;
		const end = start + "reset <= 1'b0;".length;
		expect(extractSelection("rtl/core.v", doc, start, end)).toEqual({
			path: "rtl/core.v",
			startLine: 2,
			endLine: 2,
			text: "reset <= 1'b0;",
		});
	});

	it("does not include a trailing empty line when selection ends at column 0 of the next line", () => {
		const doc = makeDoc("alpha\nbeta\ngamma\n");
		const start = "alpha\n".length;
		const end = "alpha\nbeta\n".length;
		expect(extractSelection("rtl/core.v", doc, start, end)).toEqual({
			path: "rtl/core.v",
			startLine: 2,
			endLine: 2,
			text: "beta\n",
		});
	});

	it("computes multi-line range across lines", () => {
		const doc = makeDoc("a\nb\nc\nd\n");
		expect(extractSelection("a.v", doc, 2, 7)).toEqual({
			path: "a.v",
			startLine: 2,
			endLine: 4,
			text: "b\nc\nd",
		});
	});
});

describe("formatSelectionDraft", () => {
	const sel: EditorSelection = {
		path: "rtl/reset.v",
		startLine: 12,
		endLine: 15,
		text: "if (!rst_n)\n  state <= IDLE;",
	};

	it("formats path, line range, and selected text without unsaved label when saved", () => {
		const out = formatSelectionDraft(sel, false);
		expect(out).toBe("rtl/reset.v:12-15\n```\nif (!rst_n)\n  state <= IDLE;\n```");
	});

	it("marks unsaved buffer text clearly", () => {
		const out = formatSelectionDraft(sel, true);
		expect(out).toBe("rtl/reset.v:12-15 (unsaved)\n```\nif (!rst_n)\n  state <= IDLE;\n```");
	});

	it("formats single-line selection with one line number", () => {
		const out = formatSelectionDraft({ path: "rtl/reset.v", startLine: 7, endLine: 7, text: "state <= IDLE;" }, false);
		expect(out).toBe("rtl/reset.v:7\n```\nstate <= IDLE;\n```");
	});

	it("uses a longer fence if selected text contains triple backticks", () => {
		const out = formatSelectionDraft({ path: "README.md", startLine: 1, endLine: 3, text: "```js\nx\n```" }, false);
		expect(out).toContain("````\n```js\nx\n```\n````");
	});

	it("appends to an existing chat draft without overwriting it", () => {
		expect(appendSelectionDraft("", sel, false)).toBe(formatSelectionDraft(sel, false) + "\n");
		expect(appendSelectionDraft("Why does this reset?", sel, true)).toBe(
			"Why does this reset?\n\n" + formatSelectionDraft(sel, true) + "\n",
		);
	});
});
