import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createTrace } from "../../../src/trace.ts";
import { comparePaired, exactSignTestP, type TrialRow } from "../src/run-report.ts";
import { factoryUsage } from "../src/run-usage.ts";

let root: string;
beforeEach(() => { root = mkdtempSync(path.join(os.tmpdir(), "run-report-")); });
afterEach(() => rmSync(root, { recursive: true, force: true }));

function worker(requests: number, finished: boolean) {
	const t = createTrace(root, "w");
	for (let i = 1; i <= requests; i++) { t.write({ type: "request", request: i }); t.write({ type: "response", request: i, outputTokens: 7 }); }
	if (finished) { t.write({ type: "run_end", modelCalls: requests }); t.close({ modelCalls: requests, toolCalls: 4 }); }
	return t.dir;
}

it("the evaluator total counts an aborted worker whose summary is absent", async () => {
	const usage = await factoryUsage([{ traceDir: worker(5, true) }, { traceDir: worker(5, false) }]);
	expect(usage).toMatchObject({ modelCalls: 10, tokens: 70, tokensKnown: true, incomplete: false, toolCalls: 4, toolCallsUnknown: true });
	expect((await factoryUsage([{ traceDir: worker(5, true) }, { traceDir: path.join(root, "missing") }])).incomplete).toBe(true);
});

// Synthetic dataset with hand-computed answers. Tasks a..f, three trials each (majority of valid trials).
const row = (arm: string, task: string, trial: number, verified: boolean, extra: Partial<TrialRow> = {}): TrialRow => ({ runId: `${arm}-${task}-${trial}`, arm, task, trial, verified, requests: 10, seconds: 5, tokens: 100, ...extra });
const outcomes: Record<string, [string, string]> = {
	// control passes, candidate passes
	a: ["TTT", "TTT"], b: ["TTF", "TTT"],
	// gained: control fails by majority, candidate passes
	c: ["FFT", "TTF"], d: ["FFF", "TTT"], e: ["FFF", "TFT"],
	// lost
	f: ["TTT", "FFT"],
	// both fail
	g: ["FFF", "FTF"],
};
function dataset(): TrialRow[] {
	const rows: TrialRow[] = [];
	for (const [task, [c, k]] of Object.entries(outcomes)) {
		[...c].forEach((v, i) => rows.push(row("control", task, i + 1, v === "T", { requests: 10 })));
		[...k].forEach((v, i) => rows.push(row("candidate", task, i + 1, v === "T", { requests: 6 })));
	}
	return rows;
}

it("pairs by task with majority aggregation and counts gained, lost, both pass and both fail", () => {
	const report = comparePaired(dataset(), "control", "candidate");
	expect(report.counts).toEqual({ bothPass: 2, gained: 3, lost: 1, bothFail: 1 });
	expect(report.tasks.find(t => t.task === "c")).toMatchObject({ control: { passed: 1, valid: 3, outcome: false }, candidate: { passed: 2, outcome: true }, category: "gained" });
	// Control failures are c, d, e, g: recovered 3 of 4.
	expect(report.recoveryRate).toBeCloseTo(0.75);
	// Discordant tasks: 3 gained and 1 lost. Two-sided exact p = 2 * P(X <= 1 | n=4) = 2 * 5/16.
	expect(report.signTestP).toBeCloseTo(0.625);
	expect(report.control).toMatchObject({ scheduled: 21, verified: 9, distinctTasks: 7, totalRequests: 210, requestsPerSolve: 210 / 9 });
	expect(report.candidate).toMatchObject({ verified: 3 + 3 + 2 + 3 + 2 + 1 + 1, totalRequests: 126 });
	expect(report.medianRequestsOnCommonSolves).toEqual({ control: 10, candidate: 6 });
});

it("gives the same answer when the arm order or row order is reversed", () => {
	const forward = comparePaired(dataset(), "control", "candidate");
	const reversed = comparePaired([...dataset()].reverse(), "candidate", "control");
	expect(reversed.counts).toEqual({ bothPass: forward.counts.bothPass, gained: forward.counts.lost, lost: forward.counts.gained, bothFail: forward.counts.bothFail });
	expect(reversed.control.verified).toBe(forward.candidate.verified);
	expect(reversed.control.totalRequests).toBe(forward.candidate.totalRequests);
});

it("keeps unknown requests unknown, excludes infrastructure losses, and keeps timeouts in the denominator", () => {
	const rows = [row("control", "a", 1, true), row("control", "a", 2, false, { requests: null }), row("candidate", "a", 1, true), row("candidate", "a", 2, false, { seconds: 900 }), row("candidate", "a", 3, false, { invalid: true })];
	const report = comparePaired(rows, "control", "candidate");
	expect(report.control.totalRequests).toBeNull();
	expect(report.control.requestsPerSolve).toBeNull();
	expect(report.candidate).toMatchObject({ scheduled: 3, valid: 2, verified: 1, invalidRunIds: ["candidate-a-3"] });
	expect(report.tasks[0]!.candidate).toMatchObject({ passed: 1, valid: 2, outcome: false });
});

it("rejects duplicate run ids, reports N/A for empty denominators and exact sign test values", () => {
	expect(() => comparePaired([row("control", "a", 1, true), row("control", "a", 1, true)], "control", "candidate")).toThrow(/Duplicate run id/);
	const none = comparePaired([row("control", "a", 1, true), row("candidate", "a", 1, true)], "control", "candidate");
	expect(none.recoveryRate).toBeNull();
	expect(none.signTestP).toBeNull();
	expect(exactSignTestP(5, 0)).toBeCloseTo(2 / 32);
	expect(exactSignTestP(2, 2)).toBe(1);
});
