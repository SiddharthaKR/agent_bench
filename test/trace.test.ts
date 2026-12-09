import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTrace, nullTrace } from "../src/trace.ts";
import { readTraceLedger, totalRequests } from "../src/trace-ledger.ts";

let root: string;

beforeEach(() => {
	root = mkdtempSync(path.join(os.tmpdir(), "trace-test-"));
});

afterEach(() => {
	rmSync(root, { recursive: true, force: true });
});

const noon = new Date(2026, 0, 2, 9, 5, 7); // local time

describe("createTrace", () => {
	it("names the folder by local time and sanitised label", () => {
		const t = createTrace(root, "My Run!/x", noon);
		expect(path.basename(t.dir)).toBe("20260102-090507-my-run--x");
		expect(path.isAbsolute(t.dir)).toBe(true);
		expect(existsSync(t.dir)).toBe(true);
	});

	it("adds -2 when the folder already exists", () => {
		const first = createTrace(root, "run", noon);
		const second = createTrace(root, "run", noon);
		const third = createTrace(root, "run", noon);
		expect(path.basename(first.dir)).toBe("20260102-090507-run");
		expect(path.basename(second.dir)).toBe("20260102-090507-run-2");
		expect(path.basename(third.dir)).toBe("20260102-090507-run-3");
	});

	it("writes one parseable line per event with increasing n and a t", () => {
		const t = createTrace(root, "w", noon);
		t.write({ type: "a", value: 1 });
		t.write({ type: "b" });
		const lines = readFileSync(path.join(t.dir, "trace.jsonl"), "utf8").trimEnd().split("\n");
		expect(lines).toHaveLength(2);
		const [first, second] = lines.map((l) => JSON.parse(l));
		expect(first).toMatchObject({ n: 1, type: "a", value: 1 });
		expect(second).toMatchObject({ n: 2, type: "b" });
		expect(typeof first.t).toBe("string");
		expect(Number.isNaN(Date.parse(first.t))).toBe(false);
	});

	it("keeps newlines and quotes on one line", () => {
		const t = createTrace(root, "esc", noon);
		t.write({ type: "text", body: 'line one\nline "two"\r\nthree' });
		const raw = readFileSync(path.join(t.dir, "trace.jsonl"), "utf8");
		expect(raw.trimEnd().split("\n")).toHaveLength(1);
		expect(JSON.parse(raw).body).toBe('line one\nline "two"\r\nthree');
	});

	it("writes summary.json with the summary and event count", () => {
		const t = createTrace(root, "sum", noon);
		t.write({ type: "a" });
		t.write({ type: "b" });
		t.close({ outcome: "done", calls: 4 });
		const raw = readFileSync(path.join(t.dir, "summary.json"), "utf8");
		expect(raw.endsWith("\n")).toBe(true);
		expect(raw).toContain("\n\t");
		expect(JSON.parse(raw)).toEqual({ outcome: "done", calls: 4, events: 2 });
	});

	it("adds nothing after close", () => {
		const t = createTrace(root, "closed", noon);
		t.write({ type: "a" });
		t.close({ outcome: "done" });
		t.write({ type: "late" });
		const lines = readFileSync(path.join(t.dir, "trace.jsonl"), "utf8").trimEnd().split("\n");
		expect(lines).toHaveLength(1);
		expect(JSON.parse(readFileSync(path.join(t.dir, "summary.json"), "utf8")).events).toBe(1);
	});
});

describe("nullTrace", () => {
	it("does nothing and creates no files", () => {
		const t = nullTrace();
		expect(t.dir).toBe("");
		expect(() => {
			t.write({ type: "a" });
			t.close({ outcome: "done" });
		}).not.toThrow();
		expect(existsSync(root)).toBe(true);
		expect(readdirSync(root)).toEqual([]);
	});
});

describe("request ledger", () => {
	/** A worker trace: `requests` sent, `answered` of them with usage, optionally ended. */
	function worker(label: string, requests: number, options: { ended?: boolean; answered?: number; restartNumbers?: number } = {}) {
		const t = createTrace(root, label, noon);
		t.write({ type: "run_start", agent: "fpga" });
		for (let i = 1; i <= requests; i++) {
			t.write({ type: "request", request: options.restartNumbers && i > options.restartNumbers ? i - options.restartNumbers : i, messages: 1, chars: 1, newMessages: [] });
			if (i <= (options.answered ?? requests)) t.write({ type: "response", request: i, outputTokens: 10, promptTokens: 5 });
		}
		if (options.ended !== false) { t.write({ type: "run_end", modelCalls: requests, features: { errorHints: { enabled: true, delivered: 2 }, compileAfterEdit: { enabled: true, checks: 1 } } }); t.close({ modelCalls: requests }); }
		return t.dir;
	}

	it("totals a completed five-request worker and an aborted five-request worker with no summary to ten", () => {
		const completed = worker("done", 5);
		const aborted = worker("aborted", 5, { ended: false });
		expect(existsSync(path.join(aborted, "summary.json"))).toBe(false);
		const total = totalRequests([{ id: "a", traceDir: completed }, { id: "b", traceDir: aborted }]);
		expect(total.total).toBe(10);
		expect(total.incomplete).toBe(false);
		expect(total.flags.join("\n")).toContain("b: no run_end or summary");
		// Order does not matter.
		expect(totalRequests([{ traceDir: aborted }, { traceDir: completed }]).total).toBe(10);
	});

	it("counts requests by distinct trace line, so numbering that restarts after a fallback does not merge them", () => {
		expect(readTraceLedger(worker("fallback", 6, { restartNumbers: 3 })).requests).toBe(6);
	});

	it("counts replayed events once", () => {
		const dir = worker("dup", 5, { ended: false });
		const file = path.join(dir, "trace.jsonl");
		const once = readFileSync(file, "utf8");
		writeFileSync(file, once + once);
		const ledger = readTraceLedger(dir);
		expect(ledger.requests).toBe(5);
		expect(ledger.duplicateEvents).toBeGreaterThan(0);
	});

	it("does not count a request twice when a resumed attempt is read again", () => {
		const dir = worker("resume", 5, { ended: false });
		const once = totalRequests([{ traceDir: dir, modelCalls: 5 }]);
		expect(totalRequests([{ traceDir: dir, modelCalls: 5 }, ]).total).toBe(once.total);
		expect(once.total).toBe(5);
	});

	it("flags a missing trace as incomplete instead of guessing zero", () => {
		const ledger = readTraceLedger(path.join(root, "nowhere"));
		expect(ledger.exists).toBe(false);
		expect(ledger.requests).toBeNull();
		const total = totalRequests([{ id: "x", traceDir: worker("ok", 5) }, { id: "y", traceDir: path.join(root, "nowhere") }]);
		expect(total).toMatchObject({ total: 5, incomplete: true });
		expect(totalRequests([{ id: "z" }])).toMatchObject({ total: 0, incomplete: true });
	});

	it("falls back to the saved count when the trace is gone, and reports unknown usage as unknown", () => {
		expect(totalRequests([{ traceDir: path.join(root, "gone"), modelCalls: 4 }])).toMatchObject({ total: 4, incomplete: false });
		const partial = worker("partial", 5, { ended: false, answered: 3 });
		const ledger = readTraceLedger(partial);
		expect(ledger.requests).toBe(5);
		expect(ledger.usageComplete).toBe(false);
		const silent = createTrace(root, "silent", noon);
		silent.write({ type: "request", request: 1 });
		silent.write({ type: "response", request: 1, outputTokens: 0, usageReported: false });
		expect(readTraceLedger(silent.dir).outputTokens).toBeNull();
	});
});
