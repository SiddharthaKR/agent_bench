import { randomUUID } from "node:crypto";
import { readdirSync } from "node:fs";
import path from "node:path";
import { listSavedWorkflowRuns, readJsonSafe, readSavedWorkflowRun, safeStoreDir, writeJsonAtomic } from "../run-store.ts";
import type { FactoryObservation } from "../shared/factory.ts";

export function observations(runsDir: string, runId: string): FactoryObservation[] {
	const dir = safeStoreDir(path.join(runsDir, "workflow-runs"), runId);
	if (!dir) return [];
	const folder = safeStoreDir(dir, "observations");
	if (!folder) return [];
	try {
		return readdirSync(folder).filter(name => name.endsWith(".json")).map(name => readJsonSafe<FactoryObservation>(path.join(folder, name)))
			.filter((o): o is FactoryObservation => !!o && o.runId === runId).sort((a, b) => a.observedAt.localeCompare(b.observedAt));
	} catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; }
}

export function addObservation(runsDir: string, runId: string, input: Record<string, unknown>) {
	const saved = readSavedWorkflowRun(runsDir, runId);
	const factory = saved?.state.factory;
	if (!factory || !saved?.endedAt) throw new Error("Select a finished factory run.");
	const { requirement, revision, outcome, evidence } = input;
	if (!factory.requirements.some(r => r.id === requirement) || typeof requirement !== "string") throw new Error("Unknown requirement.");
	if (revision !== factory.revision || typeof revision !== "string") throw new Error("The submitted revision differs from the saved candidate.");
	if (outcome !== "pass" && outcome !== "fail" && outcome !== "correction") throw new Error("Unknown outcome.");
	if (typeof evidence !== "string" || !evidence.trim() || evidence.length > 4000) throw new Error("Supply an evidence reference or correction of up to 4000 characters.");
	const dir = safeStoreDir(path.join(runsDir, "workflow-runs"), runId);
	const folder = dir && safeStoreDir(dir, "observations");
	if (!folder) throw new Error("Invalid observation directory.");
	const row: FactoryObservation = { id: randomUUID(), runId, revision, requirement, outcome, evidence: evidence.trim(), observedAt: new Date().toISOString() };
	writeJsonAtomic(path.join(folder, row.id + ".json"), row);
	return row;
}

/** Compare runs of the same workflow and effective models in the requested window. */
export function factoryMetrics(runsDir: string, from: string, until: string) {
	const start = Date.parse(from), end = Date.parse(until);
	if (!Number.isFinite(start) || !Number.isFinite(end) || start >= end) throw new Error("Select a valid reporting interval.");
	const cohorts = new Map<string, { workflow: string; models: string[]; runs: number; verified: number; laterFailures: number; verifiedSeconds: number; runsWithHumanIntervention: number }>();
	for (const run of listSavedWorkflowRuns(runsDir)) {
		const time = Date.parse(run.startedAt);
		if (!run.endedAt || time < start || time >= end) continue;
		const saved = readSavedWorkflowRun(runsDir, run.id);
		const factory = saved?.state.factory;
		if (!factory || !saved) continue;
		const models = [...new Set(factory.attempts.map(a => a.model ?? "unknown"))].sort();
		const key = JSON.stringify([run.workflowId, models]);
		const bucket = cohorts.get(key) ?? {workflow:run.workflowId, models, runs:0, verified:0, laterFailures:0, verifiedSeconds:0, runsWithHumanIntervention:0};
		bucket.runs++;
		if (factory.humanInterventions) bucket.runsWithHumanIntervention++;
		if (saved.state.verifiedCandidate && saved.state.status === "done") {
			bucket.verified++;
			bucket.verifiedSeconds += run.seconds;
			if (observations(runsDir, run.id).some(o => o.revision === factory.revision && o.outcome === "fail" && Date.parse(o.observedAt) < end)) bucket.laterFailures++;
		}
		cohorts.set(key, bucket);
	}
	return [...cohorts.values()].map(b => ({...b, secondsPerVerifiedRun:b.verified ? b.verifiedSeconds / b.verified : null}));
}
