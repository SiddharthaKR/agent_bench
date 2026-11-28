import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { Markdown } from "./markdown.tsx";

const html = (text: string) => renderToStaticMarkup(createElement(Markdown, { text }));

it("leaves plain text as paragraphs, keeping line breaks", () => {
	expect(html("Hello there.\nSecond line.\n\nNew paragraph.")).toBe("<div class=\"md\"><p>Hello there.<br/>Second line.</p><p>New paragraph.</p></div>");
});

it("renders headings, bold, italic, inline code and safe links", () => {
	const out = html("## Key points\nUse **bold**, *italic* and `x = 1`. See [docs](https://example.com) and [bad](javascript:alert(1)).");
	expect(out).toContain("<h2>Key points</h2>");
	expect(out).toContain("<strong>bold</strong>");
	expect(out).toContain("<em>italic</em>");
	expect(out).toContain("<code>x = 1</code>");
	expect(out).toContain('href="https://example.com"');
	expect(out).not.toContain("javascript:");
});

it("keeps fenced code exactly, with no Markdown inside it", () => {
	const out = html("```verilog\n# not a heading\nassign a = **b**;\n```");
	expect(out).toContain("<pre");
	expect(out).toContain("# not a heading\nassign a = **b**;");
	expect(out).not.toContain("<h1>");
	expect(out).not.toContain("<strong>");
});

it("renders bullet and numbered lists, with nesting", () => {
	const out = html("*   `AddressSegment`: one segment\n*   `MovedSegment`: moved\n    - nested item\n\n1. first\n2. second");
	expect(out).toContain("<ul><li><code>AddressSegment</code>: one segment</li><li><code>MovedSegment</code>: moved<ul><li>nested item</li></ul></li></ul>");
	expect(out).toContain("<ol><li>first</li><li>second</li></ol>");
});

it("renders quotes, rules and tables, and never injects raw HTML", () => {
	const out = html("> careful\n\n---\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\n<script>alert(1)</script>");
	expect(out).toContain("<blockquote>");
	expect(out).toContain("<hr/>");
	expect(out).toContain("<th>A</th>");
	expect(out).toContain("<td>2</td>");
	expect(out).not.toContain("<script>");
	expect(out).toContain("&lt;script&gt;");
});
