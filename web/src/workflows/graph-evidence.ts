import type { StepRun, WorkflowEvent, WorkflowRunState } from "../../../src/shared/api.ts";

export interface GraphAttempt {
	result: StepRun;
	lastLine?: string;
	interrupted?: boolean;
}

export type GraphEvidence = ReadonlyMap<string, readonly GraphAttempt[]>;
type EvidenceState = Pick<WorkflowRunState, "steps"> & { status: WorkflowRunState["status"] | "interrupted" };

/** A saved snapshot can provide the recorded result for each step. */
export function graphEvidenceFromSnapshot(state?: EvidenceState): GraphEvidence {
	return state ? applyGraphEvidence(undefined, { type: "state", state }) : new Map();
}

/** Fold a replay from its first event. Repeated state snapshots are expected during parallel steps. */
export function applyGraphEvidence(
	prior: GraphEvidence | undefined,
	event: Exclude<WorkflowEvent, { type: "state" }> | { type: "state"; state: EvidenceState },
): GraphEvidence {
	const evidence = new Map(prior);
	if (event.type === "question") return prior ?? evidence;
	if (event.type === "line") {
		const attempts = evidence.get(event.stepId);
		const current = attempts?.at(-1);
		if (attempts && current?.result.status === "running" && !current.interrupted) {
			evidence.set(event.stepId, [...attempts.slice(0, -1), { ...current, lastLine: event.text }]);
		}
		return evidence;
	}
	for (const result of event.state.steps) {
		if (!result) continue;
		const attempts = evidence.get(result.stepId) ?? [];
		const current = attempts.at(-1);
		const active = current?.result.status === "running" && !current.interrupted ? current : undefined;
		if (result.status === "waiting" || result.status === "kept" || result.status === "skipped") {
			if (active) {
				// Kept and skipped steps can briefly appear to be running as a parallel group starts.
				const earlier = attempts.slice(0, -1);
				if (result.status === "waiting" && event.state.status === "stopped") {
					evidence.set(result.stepId, [...earlier, { ...active, interrupted: true }]);
				} else if (earlier.length) {
					evidence.set(result.stepId, earlier);
				} else {
					evidence.delete(result.stepId);
				}
			}
			continue;
		}
		const interrupted = result.status === "running" && event.state.status === "interrupted";
		if (active?.result.round === result.round) {
			evidence.set(result.stepId, [...attempts.slice(0, -1), { ...active, result, ...(interrupted ? { interrupted } : {}) }]);
		} else if (!current || current.result.round !== result.round || current.result.status !== result.status || (current.interrupted && !interrupted)) {
			evidence.set(result.stepId, [...attempts, { result, ...(interrupted ? { interrupted } : {}) }]);
		}
	}
	return evidence;
}
