import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { GUIDE_STEPS, TOUR_KEY, shouldShowTour } from "./steps.ts";
import { GuideTour } from "./GuideTour.tsx";

it("shows the tour once, until it is finished or skipped", () => {
	expect(TOUR_KEY).toBe("ab.tour");
	expect(shouldShowTour(null)).toBe(true);
	expect(shouldShowTour("done")).toBe(false);
});

it("has short steps that each point at a real screen", () => {
	const views = ["work", "workflows", "trace", "agents", "calc"];
	expect(GUIDE_STEPS.length).toBeGreaterThanOrEqual(5);
	for (const step of GUIDE_STEPS) {
		expect(step.title.length).toBeGreaterThan(0);
		expect(step.body.length).toBeLessThan(400);
		if (step.view) expect(views).toContain(step.view);
	}
});

it("renders the current step with back, next and skip", () => {
	const html = renderToStaticMarkup(createElement(GuideTour, { onClose: () => {}, onView: () => {} }));
	expect(html).toContain(GUIDE_STEPS[0]!.title);
	expect(html).toContain(`1 of ${GUIDE_STEPS.length}`);
	for (const label of ["Skip", "Next", "Back"]) expect(html).toContain(label);
	expect(html).toContain('role="dialog"');
});

it("docs/GUIDE.md lists every tour step", () => {
	const doc = readFileSync(new URL("../../../docs/GUIDE.md", import.meta.url), "utf8");
	for (const step of GUIDE_STEPS) expect(doc).toContain(step.title);
});
