import type { WorkflowEvent } from "../../../src/shared/api.ts";

export interface ResultRow {
	when: string;
	suite: string;
	level: string;
	server: string;
	model: string;
	setup: string;
	pass: boolean;
	verdict: string;
	toolCalls: number | null;
	seconds: number | null;
	trace: string | null;
}

export interface EvalProblems { dev: string[]; heldout: string[] }

export interface StartEvalRequest {
	workflowId: string;
	server: string;
	model?: string;
	problems: string[];
	repeats?: number;
}

export type EvalProblemStatus = "waiting" | "running" | "done" | "stopped";

export interface EvalProblemState {
	/** Problem name, with " #n" for a repeat. */
	key: string;
	problem: string;
	attempt: number;
	status: EvalProblemStatus;
	/** Verdict per judge step id. */
	verdicts: Record<string, string>;
	seconds: number;
}

export interface EvalRunState {
	status: "running" | "done" | "stopped" | "failed";
	folder: string;
	judges: { id: string; name: string }[];
	problems: EvalProblemState[];
	error?: string;
}

export type EvalEvent =
	| { type: "eval"; state: EvalRunState }
	| { type: "problem"; key: string; event: WorkflowEvent };

export interface EvalRunHandle {
	readonly id: string;
	readonly events: readonly EvalEvent[];
	subscribe(listener: (event: EvalEvent) => void): () => void;
	start(): void;
	stop(): void;
}
