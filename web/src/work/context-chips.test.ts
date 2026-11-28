import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { ContextChips, withContext } from "./context-chips.tsx";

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

it("shows a chip for the file and one for the selection, each with a remove button", () => {
	const html = renderToStaticMarkup(createElement(ContextChips, { file: "rtl/top.v", selection, onRemoveFile: () => {}, onRemoveSelection: () => {} }));
	for (const text of ["rtl/top.v", "rtl/top.v:3-4", 'aria-label="Do not send the current file"', 'aria-label="Do not send the selection"']) expect(html).toContain(text);
	expect(renderToStaticMarkup(createElement(ContextChips, { onRemoveFile: () => {}, onRemoveSelection: () => {} }))).toBe("");
});
