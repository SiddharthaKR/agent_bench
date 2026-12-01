import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { HelpScreen } from "./HelpScreen.tsx";

it("provides a plain-language reference for every main app area", () => {
	const html = renderToStaticMarkup(createElement(HelpScreen, { onView() {} }));
	for (const heading of ["Start here", "Work: files, chat, and terminal", "Workflows: repeatable runs", "RTL, waveforms, and network tools", "Evals and reports", "Trace and troubleshooting", "Agents, skills, and settings"]) expect(html).toContain(heading);
	expect(html).toContain("named command from project.json");
	expect(html).toContain("YOLO auto-approves");
	expect(html).toContain("Automatic project understanding");
	expect(html).toContain("Verified, Check failed, Check is stale, or Not verified");
});
