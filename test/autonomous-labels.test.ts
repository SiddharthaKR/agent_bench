import { describe, expect, it } from "vitest";
import { aggregate, classifyRun, type RunSummary } from "../src/autonomous/labels.ts";

const gates = ["sim_core", "synth", "impl", "timing", "bitstream"];
function good(over: Partial<RunSummary> = {}): RunSummary {
	return {
		mode: "clean_start", startValid: true, termination: "completed", interventions: 0,
		authorship: { model: 5, script: 0, human: 0 }, requiredGates: gates,
		gates: gates.map(id => ({ id, passed: true, revision: "r1" })), finalRevision: "r1",
		rebuildVerified: true, artifactsFresh: true, ...over,
	};
}

describe("result labels", () => {
	it("labels a fully eligible run autonomous", () => {
		const c = classifyRun(good());
		expect(c).toMatchObject({ label: "autonomous", autonomousSolve: true, inAutonomousDenominator: true });
	});

	it("labels a known-good scripted control scripted_control, never autonomous", () => {
		const c = classifyRun(good({ authorship: { model: 0, script: 6, human: 0 } }));
		expect(c.label).toBe("scripted_control");
		expect(c.autonomousSolve).toBe(false);
		expect(c.inAutonomousDenominator).toBe(false);
		// Mixed authorship is still not model-only.
		expect(classifyRun(good({ authorship: { model: 4, script: 1, human: 0 } })).label).toBe("scripted_control");
	});

	it("labels a wrong design failed", () => {
		const gs = gates.map(id => ({ id, passed: id !== "sim_core", revision: "r1" }));
		const c = classifyRun(good({ gates: gs, termination: "failed_gate" }));
		expect(c.label).toBe("failed");
		expect(c.reasons).toContain("gate_failed:sim_core");
		expect(c.autonomousSolve).toBe(false);
		expect(c.inAutonomousDenominator).toBe(true);
	});

	it("never grants autonomous for each missing requirement", () => {
		const cases: Partial<RunSummary>[] = [
			{ rebuildVerified: false }, { artifactsFresh: false }, { finalRevision: "r2" },
			{ gates: gates.slice(1).map(id => ({ id, passed: true, revision: "r1" })) },
			{ authorship: { model: 0, script: 0, human: 0 } },
		];
		for (const c of cases) expect(classifyRun(good(c)).label, JSON.stringify(c)).toBe("failed");
	});

	it("labels interventions and human files assisted, even when everything passes", () => {
		expect(classifyRun(good({ interventions: 1 })).label).toBe("assisted");
		expect(classifyRun(good({ authorship: { model: 4, script: 0, human: 1 } })).label).toBe("assisted");
		expect(classifyRun(good({ interventions: 1 })).autonomousSolve).toBe(false);
	});

	it("excludes invalid starts and unavailable tools", () => {
		expect(classifyRun(good({ startValid: false })).label).toBe("excluded");
		expect(classifyRun(good({ termination: "tool_unavailable" })).label).toBe("excluded");
		expect(classifyRun(good({ startValid: false })).inAutonomousDenominator).toBe(false);
	});

	it("keeps repair and starter completion out of the autonomous path", () => {
		expect(classifyRun(good({ mode: "starter" })).label).toBe("starter_completion");
		expect(classifyRun(good({ mode: "repair" })).label).toBe("repair");
	});

	it("labels hardware_tested only with authorized passing evidence on the delivered revision", () => {
		expect(classifyRun(good({ hardware: { authorized: true, passed: true, revision: "r1" } })).label).toBe("hardware_tested");
		expect(classifyRun(good({ hardware: { authorized: false, passed: true, revision: "r1" } })).label).toBe("autonomous");
		expect(classifyRun(good({ hardware: { authorized: true, passed: true, revision: "old" } })).label).toBe("autonomous");
		expect(classifyRun(good({ interventions: 1, hardware: { authorized: true, passed: true, revision: "r1" } })).label).toBe("assisted");
	});

	it("aggregates without counting starter, scripted or repair runs in the denominator", () => {
		const items = [
			classifyRun(good()),
			classifyRun(good({ termination: "failed_gate", rebuildVerified: false })),
			classifyRun(good({ authorship: { model: 0, script: 3, human: 0 } })),
			classifyRun(good({ mode: "starter" })),
			classifyRun(good({ mode: "repair" })),
			classifyRun(good({ startValid: false })),
		];
		const a = aggregate(items);
		expect(a.autonomousSolves).toBe(1);
		expect(a.autonomousTrials).toBe(2);
		expect(a.excluded).toBe(1);
		expect(a.counts.scripted_control).toBe(1);
	});
});
