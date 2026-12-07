import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { addObservation, factoryMetrics, observations } from "../src/factory/observations.ts";
import { writeJsonAtomic } from "../src/run-store.ts";

test("attributes late failures to the original verified candidate and reports interventions", () => {
	const dir = mkdtempSync(path.join(os.tmpdir(), "factory-observations-"));
	try {
		for (const [id, startedAt, revision] of [
			["old", "2025-01-01T00:00:00Z", "rev1"], ["new", "2025-02-01T00:00:00Z", "rev2"],
		]) {
			writeJsonAtomic(path.join(dir, "workflow-runs", id!, "run.json"), {
				id, task: "capture", folder: dir, startedAt, endedAt: startedAt,
				workflow: { id: "capture", name: "Capture" },
				state: { status: "done", verifiedCandidate: {}, factory: {
					revision, requirements: [{ id: "capture" }], attempts: [{ model: "wire-model" }], humanInterventions: id === "old" ? 1 : 0,
				} },
			});
		}
		expect(() => addObservation(dir, "new", { revision: "rev1", requirement: "capture", outcome: "fail", evidence: "board" })).toThrow("revision");
		addObservation(dir, "old", { revision: "rev1", requirement: "capture", outcome: "fail", evidence: "board failed" });
		expect(observations(dir, "new")).toEqual([]);
		expect(factoryMetrics(dir, "2025-01-01", "2025-02-01")[0]).toMatchObject({ verified: 1, laterFailures: 0 });
		expect(factoryMetrics(dir, "2025-01-01", "2099-01-01")[0]).toMatchObject({ verified: 2, laterFailures: 1, runsWithHumanIntervention: 1 });
	} finally { rmSync(dir, { recursive: true, force: true }); }
});
