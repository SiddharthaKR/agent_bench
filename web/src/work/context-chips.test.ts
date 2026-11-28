import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { ContextChips, prepareMessageWithSessionChips, withContext } from "./context-chips.tsx";

const selection = { path: "rtl/top.v", startLine: 3, endLine: 4, text: "assign a = b;\nassign c = d;\n" };

it("adds the open file's path, and the selected lines as text, before the message", () => {
	expect(withContext("why?", { file: "rtl/top.v" })).toBe("Current file: rtl/top.v\n\nwhy?");
	const both = withContext("why?", { file: "rtl/top.v", selection });
	expect(both).toContain("Current file: rtl/top.v");
	expect(both).toContain("rtl/top.v:3-4");
	expect(both).toContain("assign a = b;\nassign c = d;");
	expect(both.endsWith("why?")).toBe(true);
	expect(withContext("why?", {})).toBe("why?");
});

it("adds session summaries before the message as Earlier session", () => {
	const msg = withContext("continue", {
		file: "rtl/top.v",
		sessions: [
			{ title: "Fix counter", summary: "Changed width to 8 bits." },
			{ title: "Add reset", summary: "Added active-low rst_n." },
		],
	});
	expect(msg).toContain("Current file: rtl/top.v");
	expect(msg).toContain('Earlier session "Fix counter":\nChanged width to 8 bits.');
	expect(msg).toContain('Earlier session "Add reset":\nAdded active-low rst_n.');
	expect(msg.endsWith("\n\ncontinue")).toBe(true);
});

it("shows a chip for the file and one for the selection, each with a remove button", () => {
	const html = renderToStaticMarkup(createElement(ContextChips, { file: "rtl/top.v", selection, onRemoveFile: () => {}, onRemoveSelection: () => {} }));
	for (const text of ["rtl/top.v", "rtl/top.v:3-4", 'aria-label="Do not send the current file"', 'aria-label="Do not send the selection"']) expect(html).toContain(text);
	expect(renderToStaticMarkup(createElement(ContextChips, { onRemoveFile: () => {}, onRemoveSelection: () => {} }))).toBe("");
});

it("renders + Session button and session chips with remove buttons", () => {
	const html = renderToStaticMarkup(createElement(ContextChips, {
		sessions: [{ id: "s1", title: "Fix counter" }],
		availableSessions: [{ id: "s2", title: "Add reset" }],
		onAddSession: () => {},
		onRemoveSession: () => {},
		onRemoveFile: () => {},
		onRemoveSelection: () => {},
	}));
	expect(html).toContain("+ Session");
	expect(html).toContain("💬");
	expect(html).toContain("Fix counter");
	expect(html).toContain('aria-label="Remove session Fix counter"');
});

it("prepareMessageWithSessionChips includes session summary once and clears chips", async () => {
	let chips = [{ id: "s1", title: "Fix counter" }];
	const first = await prepareMessageWithSessionChips(
		"first message",
		{},
		chips,
		async () => ({ summary: "Counter fixed." }),
		() => { chips = []; },
	);
	expect(first).toBe('Earlier session "Fix counter":\nCounter fixed.\n\nfirst message');
	expect(chips).toEqual([]);
	const second = await prepareMessageWithSessionChips(
		"second message",
		{},
		chips,
		async () => ({ summary: "Should not be called" }),
		() => {},
	);
	expect(second).toBe("second message");
});
