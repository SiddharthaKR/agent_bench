import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Feed } from "./Feed.tsx";
import { NotesDialog } from "./NotesDialog.tsx";
import { appendNote, buildChatNotesSource, nextNotesLimit } from "./notes.ts";
import type { FeedItem } from "./reduce.ts";

describe("web notes helpers", () => {
	it("buildChatNotesSource keeps newest messages and changed files within 12000 chars", () => {
		const oldText = "OLD_MARKER " + "x".repeat(12500);
		const items: FeedItem[] = [
			{ type: "user", id: "u1", text: oldText },
			{ type: "agent", id: "a1", text: "NEW_MARKER fixed the mux" },
		];
		const source = buildChatNotesSource(items, ["src/mux.v"], 12000);
		expect(source.length).toBeLessThanOrEqual(12000);
		expect(source).not.toContain("OLD_MARKER");
		expect(source).toContain("NEW_MARKER fixed the mux");
		expect(source).toContain("src/mux.v");
	});

	it("appendNote formats dated sections and nextNotesLimit steps 4000 -> 8000 -> 16000", () => {
		expect(appendNote("", "- Item A", "2026-11-29")).toBe("## 2026-11-29\n- Item A\n");
		expect(nextNotesLimit(4000)).toBe(8000);
		expect(nextNotesLimit(8000)).toBe(16000);
		expect(nextNotesLimit(16000)).toBeNull();
	});
});

describe("NotesDialog and Feed + Notes", () => {
	it("renders draft, current notes, character counter, and over-limit choices", () => {
		const html = renderToStaticMarkup(createElement(NotesDialog, {
			folder: "/proj",
			server: "local",
			source: "some source",
			limit: 4000,
			initialDraft: "B".repeat(200),
			initialNotes: "A".repeat(3900),
			onRaiseLimit: () => {},
			onClose: () => {},
		}));
		expect(html).toContain("New note draft");
		expect(html).toContain("Current notes");
		expect(html).toContain("/ 4000 characters");
		expect(html).toContain("Add");
		expect(html).toContain("Trim");
		expect(html).toContain("Start new notes");
		expect(html).toContain("Raise the limit");
	});

	it("omits Raise the limit when limit is already 16000", () => {
		const html = renderToStaticMarkup(createElement(NotesDialog, {
			folder: "/proj",
			server: "local",
			source: "some source",
			limit: 16000,
			initialDraft: "B".repeat(200),
			initialNotes: "A".repeat(15900),
			onRaiseLimit: () => {},
			onClose: () => {},
		}));
		expect(html).toContain("Trim");
		expect(html).toContain("Start new notes");
		expect(html).not.toContain("Raise the limit");
	});

	it("Feed renders + Notes under agent answers when onAddToNotes is passed", () => {
		const html = renderToStaticMarkup(createElement(Feed, {
			item: { type: "agent", id: "a1", text: "Fixed the bug." },
			answer: async () => {},
			waiting: false,
			onAddToNotes: () => {},
		}));
		expect(html).toContain("+ Notes");
	});
});
