import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { SessionPicker } from "./SessionPicker.tsx";

const sessions = [
	{ id: "a", title: "Fix the counter", agent: "general", server: "local", askFirst: true },
	{ id: "b", title: "Explain the docs", agent: "general", server: "local", askFirst: true },
];
const noop = () => {};

it("shows the current session on a closed picker, with no rename/delete rows in the list", () => {
	const html = renderToStaticMarkup(createElement(SessionPicker, { sessions, activeId: "b", onOpen: noop, onSelect: noop, onRename: noop, onDelete: noop }));
	expect(html).toContain("Explain the docs");
	expect(html).toContain('aria-expanded="false"');
	expect(html).not.toContain("Rename this session");
});

it("open: + New session first, then each session with its own continue, rename and delete buttons", () => {
	const html = renderToStaticMarkup(createElement(SessionPicker, { sessions, activeId: "b", initiallyOpen: true, onOpen: noop, onSelect: noop, onContinue: noop, onRename: noop, onDelete: noop }));
	expect(html.indexOf("+ New session")).toBeLessThan(html.indexOf("Fix the counter"));
	for (const title of ["Fix the counter", "Explain the docs"]) {
		expect(html).toContain(`aria-label="Continue from ${title}"`);
		expect(html).toContain(`aria-label="Rename ${title}"`);
		expect(html).toContain(`aria-label="Delete ${title}"`);
	}
	expect(html).toContain('aria-selected="true"');
});

it("says New session when none is open", () => {
	const html = renderToStaticMarkup(createElement(SessionPicker, { sessions, activeId: undefined, onOpen: noop, onSelect: noop, onRename: noop, onDelete: noop }));
	expect(html).toContain("New session");
});
