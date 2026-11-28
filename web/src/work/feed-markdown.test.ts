import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { Feed } from "./Feed.tsx";

it("formats agent answers, including plans, while thinking stays plain", () => {
	const props = {
		item: { type: "agent" as const, id: "a", text: "**answer**", thinking: "**thought**" },
		answer: async () => {}, waiting: false, showPlanActions: true,
	};
	const render = (renderMarkdown: boolean) => renderToStaticMarkup(createElement(Feed, { ...props, renderMarkdown }));
	expect(render(true)).toContain("<strong>answer</strong>");
	expect(render(true)).toContain("**thought**");
	expect(render(false)).toContain("**answer**");
});
