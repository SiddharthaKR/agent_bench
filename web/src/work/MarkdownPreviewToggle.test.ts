import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { MarkdownPreviewToggle } from "./MarkdownPreviewToggle.tsx";

it("offers Preview and Source only for Markdown paths", () => {
	const render = (path: string, preview = false) => renderToStaticMarkup(createElement(MarkdownPreviewToggle, { path, preview, onToggle: () => {} }));
	expect(render("notes.md")).toContain(">Preview</button>");
	expect(render("guide.MARKDOWN", true)).toContain(">Source</button>");
	expect(render("notes.md.txt")).toBe("");
});
