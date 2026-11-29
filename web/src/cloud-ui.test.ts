import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { SettingsMenu, DEFAULT_SETTINGS } from "./settings.tsx";
import { QuestionCard } from "./QuestionCard.tsx";

it("shows the gear controls and the exact outgoing text with approval choices", () => {
	const menu = renderToStaticMarkup(createElement(SettingsMenu, { initiallyOpen: true, guidesAllowed: true, settings: DEFAULT_SETTINGS, change() {} }));
	expect(menu).toContain("Cloud helper");
	expect(menu).toContain("Edit redaction list");
	const card = renderToStaticMarkup(createElement(QuestionCard, { question: { id: "q", question: "Send?", answer: null, kind: "cloud_preview", previewText: "ADDR_1 here" }, answer: async () => {} }));
	for (const label of ["ADDR_1 here", "Send", "Edit", "Cancel"]) expect(card).toContain(label);
});
