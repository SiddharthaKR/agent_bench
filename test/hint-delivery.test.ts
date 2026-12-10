import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PROVENANCE } from "../src/error-library/index.ts";
import { countHintLines } from "../src/hint-delivery.ts";
import { buildRunRecord } from "../src/run-record.ts";
import { readTraceLedger } from "../src/trace-ledger.ts";

let root: string;
beforeEach(() => { root = mkdtempSync(path.join(os.tmpdir(), "hint-delivery-")); });
afterEach(() => rmSync(root, { recursive: true, force: true }));

const RULE = "Hint: this name is not declared in this module.";
const LIBRARY = `${PROVENANCE}check the port width.`;

/** Writes events as the agent's trace does, one JSON object per line, numbering them unless an event carries its own n. */
function trace(name: string, events: Record<string, unknown>[], rawLines: string[] = []): string {
	const dir = path.join(root, name);
	mkdirSync(dir, { recursive: true });
	const lines = events.map((event, index) => JSON.stringify({ n: index + 1, ...event }));
	writeFileSync(path.join(dir, "trace.jsonl"), [...lines, ...rawLines].join("\n") + "\n");
	return dir;
}
const request = (n: number, content: string) => ({ type: "request", request: n, newMessages: [{ role: "user", content }] });

describe("countHintLines", () => {
	it("separates rule hints from error-library hints and ignores prose that mentions a hint", () => {
		expect(countHintLines(`failed\n${RULE}\n${LIBRARY}\nsee the Hint: in the docs`)).toEqual({ library: 1, rule: 1 });
		expect(countHintLines("no hint here")).toEqual({ library: 0, rule: 0 });
	});
});

describe("trace hint delivery", () => {
	it("counts a hint only when a request that was sent carries it, split by prompt and tool result", () => {
		const dir = trace("both", [
			request(1, `Fix the design.\n${RULE}`),
			{ type: "response", request: 1 },
			request(2, `Wrote the file.\n${RULE}\n${LIBRARY}`),
		]);
		expect(readTraceLedger(dir).hints).toEqual({ prompt: { library: 0, rule: 1 }, toolResult: { library: 1, rule: 1 } });
	});

	it("counts nothing for a hint generated just before cancellation because no request carried it", () => {
		const dir = trace("cancelled", [
			{ type: "run_start" },
			{ type: "model_error", request: 1, reason: "aborted", error: "Stopped." },
			{ type: "run_end", reason: "aborted" },
		]);
		expect(readTraceLedger(dir).hints).toEqual({ prompt: { library: 0, rule: 0 }, toolResult: { library: 0, rule: 0 } });
	});

	it("counts several hints in one trial", () => {
		const dir = trace("many", [request(1, `${RULE}\n${LIBRARY}`), request(2, RULE), request(3, RULE)]);
		expect(readTraceLedger(dir).hints).toEqual({ prompt: { library: 1, rule: 1 }, toolResult: { library: 0, rule: 2 } });
	});

	it("counts a replayed event once", () => {
		const first = JSON.stringify({ n: 1, ...request(1, RULE) });
		const dir = trace("dup", [request(1, RULE)], [first, first]);
		const ledger = readTraceLedger(dir);
		expect(ledger.hints).toEqual({ prompt: { library: 0, rule: 1 }, toolResult: { library: 0, rule: 0 } });
		expect(ledger.duplicateEvents).toBe(2);
	});

	it("reports zero hints for a trace that carried none", () => {
		const dir = trace("none", [request(1, "Fix it."), request(2, "Wrote the file.")]);
		expect(readTraceLedger(dir).hints).toEqual({ prompt: { library: 0, rule: 0 }, toolResult: { library: 0, rule: 0 } });
	});

	it("leaves the counts unknown, not zero, when the trace is missing", () => {
		expect(readTraceLedger(path.join(root, "absent")).hints).toBeNull();
		expect(readTraceLedger(undefined).hints).toBeNull();
	});
});

describe("run record hint delivery", () => {
	const base = { runId: "r", startedAt: "2026-12-10T00:00:00Z", server: "local", model: "m", terminalReason: "done" };

	it("sums the scopes over attempts and leaves the funnel's own counts alone", () => {
		const a = trace("a", [request(1, RULE), request(2, `${RULE}\n${LIBRARY}`)]);
		const b = trace("b", [request(1, `${RULE}\n${RULE.replace("name", "port")}`)]);
		const record = buildRunRecord({ ...base, flags: { errorHints: true }, attempts: [{ traceDir: a }, { traceDir: b }], hintFunnel: { eligible: 2, generated: 3, delivered: 3, relevantEdit: 0 } });
		expect(record.hintDelivery).toEqual({ source: "traces", prompt: { library: 0, rule: 3 }, toolResult: { library: 1, rule: 1 } });
		expect(record.hintFunnel).toMatchObject({ eligible: 2, generated: 3, delivered: 3 });
		expect(record.features.errorHints?.delivered).toBeNull(); // neither trace ended, so the legacy counter stays unknown
	});

	it("marks the record unknown when any attempt's trace is missing", () => {
		const a = trace("a", [request(1, RULE)]);
		const record = buildRunRecord({ ...base, flags: { errorHints: true }, attempts: [{ traceDir: a }, { traceDir: path.join(root, "gone") }] });
		expect(record.hintDelivery).toEqual({ source: "unknown", prompt: null, toolResult: null });
	});

	it("omits hint delivery when hints were off and nothing was counted", () => {
		const a = trace("a", [request(1, "Fix it.")]);
		expect(buildRunRecord({ ...base, flags: { errorHints: false }, attempts: [{ traceDir: a }] }).hintDelivery).toBeUndefined();
	});
});
