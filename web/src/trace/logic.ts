import type { TraceInfo, TraceRow } from "../../../src/shared/trace.ts";

export type TraceStatus = "running" | "idle" | "ended";

export interface TraceFilters {
	model: string;
	agent: string;
	status: TraceStatus | "";
	session: "" | "current" | "chat" | "standalone";
	query: string;
}

export function traceStatus(run: TraceInfo): TraceStatus {
	if (!run.ended) return "running";
	return run.sessionId ? "idle" : "ended";
}

export function filterRuns(runs: TraceInfo[], filters: TraceFilters, sessionId: string): TraceInfo[] {
	const terms = filters.query.trim().toLowerCase().split(/\s+/).filter(Boolean);
	return runs.filter((run) => {
		if (filters.model && filters.model !== run.model) return false;
		if (filters.agent && filters.agent !== run.agent) return false;
		if (filters.status && filters.status !== traceStatus(run)) return false;
		if (filters.session === "current" && (!sessionId || run.sessionId !== sessionId)) return false;
		if (filters.session === "chat" && !run.sessionId) return false;
		if (filters.session === "standalone" && run.sessionId) return false;
		const metadata = [run.task, run.id, run.sessionId, run.agent, run.model, run.server, run.reason].join(" ").toLowerCase();
		return terms.every((term) => metadata.includes(term));
	});
}

export function selectTrace(runs: TraceInfo[], selected: string, sessionId: string, follow: boolean): string {
	if (!follow) {
		if (runs.some((run) => run.id === selected)) return selected;
		const current = sessionId && runs.find((run) => run.sessionId === sessionId);
		if (current) return current.id;
	}
	return runs[0]?.id ?? "";
}

export function formatElapsed(ms: number): string {
	const seconds = Math.floor(Math.max(0, ms) / 1000);
	return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

export function formatTokens(tokens: number): string {
	return `${(tokens / 1000).toFixed(1)}k`;
}

export function isTraceError(kind: TraceRow["kind"]): boolean {
	return kind === "tool error" || kind === "bad tool call" || kind === "error";
}

export function filterRows(rows: TraceRow[], errorsOnly: boolean): TraceRow[] {
	return errorsOnly ? rows.filter((row) => isTraceError(row.kind) || row.kind === "guard") : rows;
}
