import { describe, expect, it } from "vitest";
import type { TraceInfo, TraceRow } from "../../../src/shared/trace.ts";
import { filterRows, filterRuns, formatElapsed, formatTokens, isTraceError, selectTrace, traceStatus, type TraceFilters } from "./logic.ts";

const base: TraceInfo = { id: "t1", agent: "General", model: "m1", server: "local", task: "Check timing", startedAt: "2026-01-01T00:00:00Z", ended: true, modelCalls: 1, toolErrors: 0 };
const runs: TraceInfo[] = [
	{ ...base, id: "t3", reason: "aborted" },
	{ ...base, id: "t2", agent: "FPGA", model: "m2", sessionId: "chat-2", ended: false },
	{ ...base, sessionId: "chat-1" },
];

describe("trace selection", () => {
	it("prefers the current chat on entry, preserves a manual selection, and can follow the latest match", () => {
		expect(selectTrace(runs, "", "chat-1", false)).toBe("t1");
		expect(selectTrace(runs, "t2", "chat-1", false)).toBe("t2");
		expect(selectTrace(runs, "t1", "chat-1", true)).toBe("t3");
		expect(selectTrace(runs.slice(0, 1), "t1", "chat-1", false)).toBe("t3");
		expect(selectTrace([], "t1", "chat-1", false)).toBe("");
	});

	it("combines model, agent, status, session scope and case-insensitive metadata search", () => {
		const filters: TraceFilters = { model: "m2", agent: "FPGA", status: "running", session: "current", query: "  CHAT-2 timing  " };
		expect(filterRuns(runs, filters, "chat-2").map((run) => run.id)).toEqual(["t2"]);
		expect(filterRuns(runs, filters, "chat-1")).toEqual([]);
		for (const patch of [{ model: "m1" }, { agent: "General" }, { status: "idle" }, { query: "unknown" }] as const) {
			expect(filterRuns(runs, { ...filters, ...patch }, "chat-2")).toEqual([]);
		}
		expect(traceStatus(runs[0]!)).toBe("ended");
		expect(traceStatus(runs[1]!)).toBe("running");
		expect(traceStatus(runs[2]!)).toBe("idle");
	});
});

describe("trace formatting", () => {
	it("formats elapsed time as minutes and whole seconds", () => {
		expect(formatElapsed(72099)).toBe("1m 12s");
		expect(formatElapsed(0)).toBe("0m 0s");
		expect(formatElapsed(-1)).toBe("0m 0s");
		expect(formatElapsed(3600000)).toBe("60m 0s");
	});
	it("formats context tokens in thousands with one decimal", () => {
		expect(formatTokens(0)).toBe("0.0k");
		expect(formatTokens(12560)).toBe("12.6k");
	});
	it("filters errors and guards while preserving order", () => {
		const kinds: TraceRow["kind"][] = ["system", "user", "thinking", "tool call", "tool result", "tool error", "bad tool call", "reply", "guard", "error"];
		const rows = kinds.map((kind, id) => ({ kind, id: String(id), call: 1, direction: "sent" as const, title: "", text: "", meta: "", raw: null }));
		expect(filterRows(rows, false)).toBe(rows);
		expect(filterRows(rows, true).map((row) => row.kind)).toEqual(["tool error", "bad tool call", "guard", "error"]);
		expect(kinds.filter(isTraceError)).toEqual(["tool error", "bad tool call", "error"]);
		expect(filterRows([], true)).toEqual([]);
	});
});
