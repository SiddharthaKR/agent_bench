import type { VerificationSummary } from "./api.ts";

export interface TraceInfo {
	questions?: number;
	unanswered?: number;
	id: string;
	/** The chat session that wrote this trace, when it was one. */
	sessionId?: string;
	/** Last turn's generation speed and the context size at its end, from summary.json. */
	tokensPerSec?: number;
	contextTokens?: number;
	agent: string;
	server?: string;
	model: string;
	task: string;
	startedAt: string;
	ended: boolean;
	reason?: string;
	modelCalls: number;
	toolErrors: number;
}

export interface TraceRow {
	id: string;
	call: number;
	direction: "sent" | "received";
	kind: "question" | "system" | "user" | "thinking" | "tool call" | "tool result" | "tool error" | "bad tool call" | "reply" | "guard" | "error" | "approval";
	title: string;
	text: string;
	meta: string;
	raw: unknown;
	ttftMs?: number;
	genTokPerSec?: number;
	stopReason?: string;
	runaway?: boolean;
	/** Set when the call came in a model's native format (or only in its reasoning) and was converted. */
	nativeCall?: string;
}

export interface TraceDetail {
	info: TraceInfo;
	contextTokens: number;
	outputTokens: number;
	elapsedMs: number;
	rows: TraceRow[];
	verification?: VerificationSummary;
}
