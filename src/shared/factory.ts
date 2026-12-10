export interface FactoryRequirement {
	id: string;
	text: string;
	checks: string[];
}

export interface FactoryAttempt {
	stepId: string;
	round: number;
	strategy: string;
	fingerprint: string;
	revision: string;
	server?: string;
	model?: string;
	agent: string;
	task: string;
	skills?: string[];
	tools?: string[];
	configHash: string;
	startedAt: string;
	endedAt?: string;
	traceDir?: string;
	modelCalls?: number;
	status: "running" | "interrupted" | "passed" | "failed";
	message?: string;
	failureClass?: "engineering" | "infrastructure" | "specification";
}

export interface FactoryCheck {
	stepId: string;
	round: number;
	command: string;
	revision: string;
	passed: boolean;
	finishedAt: string;
}

export interface FactoryObservation {
	id: string;
	runId: string;
	revision: string;
	requirement: string;
	outcome: "pass" | "fail" | "correction";
	evidence: string;
	observedAt: string;
}

export interface FactoryRunState {
	facts?: { id: string; value: string; source: string }[];
	missingFacts?: string[];
	repairStartRound?: number;
	workspace: string;
	humanInterventions?: number;
	promotedWorkspace?: string;
	/** The checked snapshot could not be published because a retryable filesystem error persisted. */
	promotionFailure?: string;
	/** Revisions a repair produced that were rolled back because they damaged the best one. */
	rejectedRevisions?: { revision: string; reason: string; round: number }[];
	servers: string[];
	deadline: number;
	maxAttempts: number;
	goalHash: string;
	requirements: FactoryRequirement[];
	requiredChecks: string[];
	revision: string;
	attempts: FactoryAttempt[];
	modelCalls?: number;
	/** True when some attempt has no readable trace and no saved count, so modelCalls is a lower bound. */
	requestsIncomplete?: boolean;
	checks: FactoryCheck[];
}
