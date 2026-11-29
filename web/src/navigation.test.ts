import { expect, it } from "vitest";
import { initialView } from "./navigation.ts";

it("restores Evals and migrates the old Results view", () => {
	expect(initialView("evals", true, true)).toBe("evals");
	expect(initialView("results", true, true)).toBe("evals");
});

it("does not restore evaluations without Lab tools or the optional plugin", () => {
	expect(initialView("evals", false, true)).toBe("work");
	expect(initialView("results", true, false)).toBe("work");
});

it("preserves other views and falls back for stale names", () => {
	for (const view of ["work", "workflows", "trace", "agents", "calc"] as const) expect(initialView(view, false, false)).toBe(view);
	expect(initialView("obsolete", true, true)).toBe("work");
});
