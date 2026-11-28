import { expect, it } from "vitest";
import { guidesEnabled } from "../src/config.ts";

// AGENT_BENCH_GUIDES=off (set at setup) hides the beginner guides: the first-use tour and the Workflow tutorial.
it("turns the beginner guides off only when AGENT_BENCH_GUIDES says so", () => {
	expect(guidesEnabled({})).toBe(true);
	expect(guidesEnabled({ AGENT_BENCH_GUIDES: "on" })).toBe(true);
	for (const value of ["off", "OFF", "0", "false", "no"]) expect(guidesEnabled({ AGENT_BENCH_GUIDES: value })).toBe(false);
});
