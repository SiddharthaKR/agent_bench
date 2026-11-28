import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { CLOSABLE_PANELS, closedPanels, readOpen, PanelClose, ReopenBar } from "./panel-visibility.tsx";

it("treats every panel as open unless it was saved as closed", () => {
	const store = new Map<string, string>([["ab.open.repoMap", "false"]]);
	const get = (key: string) => store.get(key) ?? null;
	expect(readOpen("repoMap", get)).toBe(false);
	expect(readOpen("chat", get)).toBe(true);
	expect(closedPanels({ commands: true, changes: true, repoMap: false, terminal: false, chat: true })).toEqual(["repoMap", "terminal"]);
});

it("names each closable panel", () => {
	expect(Object.keys(CLOSABLE_PANELS)).toEqual(["commands", "changes", "repoMap", "terminal", "chat"]);
	expect(CLOSABLE_PANELS.chat).toBe("Agent chat");
});

it("renders a close button and a row to reopen closed panels", () => {
	expect(renderToStaticMarkup(createElement(PanelClose, { panel: "repoMap", onClose: () => {} }))).toContain('aria-label="Close Repo map"');
	const bar = renderToStaticMarkup(createElement(ReopenBar, { closed: ["repoMap", "chat"], onOpen: () => {} }));
	expect(bar).toContain("Repo map");
	expect(bar).toContain("Agent chat");
	expect(renderToStaticMarkup(createElement(ReopenBar, { closed: [], onOpen: () => {} }))).toBe("");
});
