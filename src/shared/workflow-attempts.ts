import type { StepRun, WorkflowEvent, WorkflowRunState } from "./api.ts";

export interface GraphAttempt {
	result: StepRun;
	lastLine?: string;
	interrupted?: boolean;
}

export type GraphEvidence = ReadonlyMap<string, readonly GraphAttempt[]>;
export type SavedStepAttempts = Record<string, GraphAttempt[]>;
type EvidenceState = Pick<WorkflowRunState, "steps"> & { status: WorkflowRunState["status"] | "interrupted" };
const maxAttemptsPerStep = 32;
const maxOutputLength = 16_384;
const maxProgressLength = 2_048;

/** A saved snapshot can provide the recorded result for each step. */
export function graphEvidenceFromSnapshot(state?: EvidenceState): GraphEvidence {
	return state ? applyGraphEvidence(undefined, { type: "state", state }) : new Map();
}

export function graphEvidenceFromSaved(state?: EvidenceState, saved?: SavedStepAttempts): GraphEvidence {
	const evidence = new Map(graphEvidenceFromSnapshot(state));
	for (const [stepId, entries] of Object.entries(saved ?? {})) {
		if (!Array.isArray(entries)) continue;
		const attempts = entries.slice(-maxAttemptsPerStep).filter((attempt) => attempt?.result?.stepId === stepId && typeof attempt.result.text === "string");
		const latest = attempts.at(-1);
		if (!latest) continue;
		if (latest?.result.status === "running" && state?.status === "interrupted") {
			evidence.set(stepId, [...attempts.slice(0, -1), { ...latest, interrupted: true }]);
		} else {
			evidence.set(stepId, attempts);
		}
	}
	return evidence;
}

/** Historical entries retain the text evidence without duplicating plot or network payloads. */
export function saveStepAttempts(evidence: GraphEvidence): SavedStepAttempts {
	return Object.fromEntries(Array.from(evidence, ([stepId, attempts]) => [stepId, attempts.map(({ result, lastLine, interrupted }) => {
		const { status, round, ms, server, model, text, failureEvidence, repairEdits } = result;
		return { result: { stepId, status, round, ms, server, model, text: text.slice(-maxOutputLength), ...(failureEvidence ? { failureEvidence } : {}), ...(repairEdits ? { repairEdits } : {}) }, lastLine: lastLine?.slice(-maxProgressLength), interrupted };
	})]));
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
			evidence.set(result.stepId, [...attempts.slice(1 - maxAttemptsPerStep), { result, ...(interrupted ? { interrupted } : {}) }]);
		}
	}
	return evidence;
}
