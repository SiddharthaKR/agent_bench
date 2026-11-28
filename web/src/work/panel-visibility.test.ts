import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { Closable, SectionHeader, CLOSABLE_PANELS, closedPanels, readOpen, PanelClose, ReopenBar } from "./panel-visibility.tsx";

it("treats every panel as open unless it was saved as closed", () => {
	const store = new Map<string, string>([["ab.open.repoMap", "false"]]);
	const get = (key: string) => store.get(key) ?? null;
	expect(readOpen("repoMap", get)).toBe(false);
	expect(readOpen("chat", get)).toBe(true);
	expect(closedPanels({ folder: true, commands: true, search: true, files: true, changes: true, repoMap: false, terminal: false, chat: true, session: true, figures: false, status: true })).toEqual(["repoMap", "terminal", "figures"]);
});

it("names each closable panel", () => {
	expect(Object.keys(CLOSABLE_PANELS)).toEqual(["folder", "commands", "search", "files", "changes", "repoMap", "terminal", "chat", "session", "figures", "status"]);
	expect(CLOSABLE_PANELS.chat).toBe("Agent chat");
});

it("renders a close button and a row to reopen closed panels", () => {
	expect(renderToStaticMarkup(createElement(PanelClose, { panel: "repoMap", onClose: () => {} }))).toContain('aria-label="Close Repo map"');
	const bar = renderToStaticMarkup(createElement(ReopenBar, { closed: ["repoMap", "chat"], onOpen: () => {} }));
	expect(bar).toContain("Repo map");
	expect(bar).toContain("Agent chat");
	expect(renderToStaticMarkup(createElement(ReopenBar, { closed: [], onOpen: () => {} }))).toBe("");
});

it("puts the close button inside a part that has no title bar", () => {
	const html = renderToStaticMarkup(createElement(Closable, { panel: "search", onClose: () => {} }, createElement("input")));
	expect(html).toContain('class="closable');
	expect(html).toContain('aria-label="Close Find in files"');
});

it("renders a VS Code style header that folds and closes a section", () => {
	const open = renderToStaticMarkup(createElement(SectionHeader, { panel: "repoMap", folded: false, onToggle: () => {}, onClose: () => {}, actions: createElement("button", null, "Refresh") }));
	for (const text of ['aria-expanded="true"', "▾", "Repo map", "Refresh", 'aria-label="Close Repo map"']) expect(open).toContain(text);
	const folded = renderToStaticMarkup(createElement(SectionHeader, { panel: "repoMap", folded: true, onToggle: () => {}, onClose: () => {}, actions: createElement("button", null, "Refresh") }));
	expect(folded).toContain("▸");
	expect(folded).not.toContain("Refresh");
});

it("lists closed panels in one dropdown instead of a row of buttons", () => {
	const bar = renderToStaticMarkup(createElement(ReopenBar, { closed: ["repoMap", "chat", "figures"], onOpen: () => {} }));
	expect(bar).toContain("<select");
	expect(bar).toContain("Show closed panel (3)");
	expect(bar).not.toContain("<button");
});
