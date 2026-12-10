import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTrace } from "../../../src/trace.ts";
import type { RunRecordInput } from "../../../src/run-record.ts";
import { pairedFromReconciled, reconcileRuns, reconcileTrial, reconciliationTable, summarizeReconciled } from "../src/reconcile.ts";
import { comparePaired, rowFromRecord } from "../src/run-report.ts";
import { finalizeTrial, infrastructureLoss } from "../src/trial-outcome.ts";

let root: string;
beforeEach(() => { root = mkdtempSync(path.join(os.tmpdir(), "trial-outcome-")); });
afterEach(() => rmSync(root, { recursive: true, force: true }));

function worker(requests = 2, answered = true) {
	const t = createTrace(root, "w");
	for (let i = 1; i <= requests; i++) { t.write({ type: "request", request: i }); if (answered) t.write({ type: "response", request: i, outputTokens: 5 }); }
	t.write({ type: "run_end", modelCalls: requests });
	return t.dir;
}

const REV = "a".repeat(64), OTHER = "b".repeat(64);
/** Harness run on a task with a private judge: the workflow claims verified from one public gate. */
function trial(id: string, scenario: { judge?: string; judgedRevision?: string; public?: boolean; workflowDone?: boolean; judged?: boolean; invalid?: string }): { input: RunRecordInput; verdict: string; text: string } {
	const judged = scenario.judged !== false;
	const verdict = "judge" in scenario ? scenario.judge : "PASS";
	return {
		verdict: verdict ?? "skipped: needs Vivado", text: "judge output",
		input: {
			runId: id, startedAt: "2026-12-10T00:00:00Z", server: "local", model: "m", terminalReason: "done",
			attempts: [{ traceDir: worker() }],
			claimed: scenario.public !== false, requiredChecks: ["regression"], gates: [{ id: "regression", passed: scenario.public !== false, revision: REV }], deliveredRevision: REV,
			independent: judged ? { required: true, verdict, judgedRevision: scenario.judgedRevision ?? REV, deliveredRevision: REV } : undefined,
			completed: scenario.workflowDone === false ? false : undefined, invalid: scenario.invalid,
		},
	};
}
function run(id: string, scenario: Parameters<typeof trial>[1]) {
	const t = trial(id, scenario);
	return finalizeTrial(t.input, { verdict: t.verdict, text: t.text });
}

describe("finalizeTrial: the final verdict needs the independent verdict", () => {
	it("public pass plus private fail is a false claim, not a verified solve", () => {
		const out = run("r1", { judge: "FAIL 4 mismatches" });
		expect(out.record.verdict).toMatchObject({ claimed: true, publicVerified: true, independent: "fail", falseClaim: true, verified: false, status: "failed" });
		expect(out).toMatchObject({ verified: false, pass: false });
	});
	it("both pass is verified and agrees everywhere", () => {
		const out = run("r2", {});
		expect(out.record.verdict).toMatchObject({ claimed: true, publicVerified: true, independent: "pass", falseClaim: false, verified: true, status: "verified" });
		expect(out).toMatchObject({ verified: true, pass: true, verdict: "PASS" });
	});
	it("a missing or skipped judge never yields verified", () => {
		for (const judge of [undefined, "", "skipped: needs Vivado"]) {
			const out = run("r3", { judge, });
			expect(out.record.verdict).toMatchObject({ verified: false, status: "unknown", falseClaim: false });
			expect(out.pass).toBe(false);
		}
	});
	it("a judge verdict on other bytes than were delivered is stale and withheld, even when it says PASS", () => {
		const out = run("r4", { judge: "PASS", judgedRevision: OTHER });
		expect(out.record.verdict).toMatchObject({ independent: "stale", verified: false, status: "unknown" });
		expect(out.verdict).toBe("FAIL");
		expect(out.text).toMatch(/^UNVERIFIED: .*saw revision/);
		const unrecorded = finalizeTrial({ ...trial("r4b", {}).input, independent: { required: true, verdict: "PASS" } }, { verdict: "PASS", text: "" });
		expect(unrecorded.record.verdict).toMatchObject({ independent: "stale", verified: false });
	});
	it("a public-only workflow, with no independent judge, keeps the gated claim as the verdict", () => {
		expect(run("r5", { judged: false }).record.verdict).toMatchObject({ independent: "not required", verified: true, status: "verified" });
		const failedGate = run("r5b", { judged: false, public: false });
		expect(failedGate.record.verdict).toMatchObject({ verified: false });
		expect(failedGate.record.verdict.independent).toBe("not required");
	});
	it("a judge pass cannot rescue a failed public gate or an unfinished workflow", () => {
		expect(run("r6", { public: false }).record.verdict).toMatchObject({ verified: false, status: "failed" });
		expect(run("r7", { workflowDone: false }).record.verdict).toMatchObject({ verified: false, status: "failed" });
	});
	it("a trial lost to infrastructure is invalid, not a failed solve", () => {
		expect(run("r8", { invalid: "ECONNREFUSED" }).record.verdict).toMatchObject({ verified: false, status: "invalid", invalidReason: "ECONNREFUSED" });
	});
});

describe("aggregation follows the final verdict", () => {
	it("summary, record, exported row and paired report agree on one set of trials", () => {
		// Control: public pass + private fail (x2, retained false claims), both pass, missing judge, invalid. Candidate: all both-pass.
		const control = [
			run("c1", { judge: "FAIL" }), run("c2", { judge: "FAIL" }), run("c3", {}), run("c4", { judge: undefined }), run("c5", { invalid: "ECONNREFUSED" }),
		];
		const candidate = [run("k1", {}), run("k2", {}), run("k3", {}), run("k4", {}), run("k5", {})];
		const rows = [
			...control.map((o, i) => rowFromRecord(o.record, { arm: "control", task: "t" + (i % 2), trial: i + 1 })),
			...candidate.map((o, i) => rowFromRecord(o.record, { arm: "candidate", task: "t" + (i % 2), trial: i + 1 })),
		];
		// The exported row agrees with the saved record and with the result's verdict/pass.
		control.forEach((o, i) => { expect(rows[i]!.verified).toBe(o.record.verdict.verified); expect(o.pass).toBe(o.record.verdict.verified); });
		const report = comparePaired(rows, "control", "candidate");
		expect(report.control).toMatchObject({ scheduled: 5, valid: 4, verified: 1, falseClaims: 2, unknown: 1, invalidRunIds: ["c5"] });
		expect(report.candidate).toMatchObject({ scheduled: 5, valid: 5, verified: 5, falseClaims: 0, unknown: 0 });
		// The public gates alone would have shown 4 of 4 valid control trials solved.
		expect(control.filter(o => !o.record.verdict.invalidReason && o.record.verdict.publicVerified).length).toBe(4);
	});
});

describe("infrastructureLoss", () => {
	it("makes a trusted publication lock failure invalid even when the independent judge passes", () => {
		const reason = "Factory promotion rename failed (EPERM).";
		const invalid = infrastructureLoss([worker(3)], reason);
		const outcome = run("promotion-lock", { workflowDone: false, public: false, invalid });
		expect(outcome.record.verdict).toMatchObject({ status: "invalid", verified: false, invalidReason: reason });
		expect(outcome.pass).toBe(false);
	});

	it("flags a trial whose server never answered, but not a timeout or a wrong answer", () => {
		const down = createTrace(root, "down");
		down.write({ type: "request", request: 1 });
		down.write({ type: "model_error", request: 1, reason: "network", error: "fetch failed: ECONNREFUSED 127.0.0.1:11434" });
		expect(infrastructureLoss([down.dir])).toContain("ECONNREFUSED");
		expect(infrastructureLoss([worker(3)])).toBeUndefined();
		const timeout = createTrace(root, "timeout");
		timeout.write({ type: "request", request: 1 });
		timeout.write({ type: "model_error", request: 1, reason: "timeout", error: "The operation timed out" });
		expect(infrastructureLoss([timeout.dir])).toBeUndefined();
		const answeredThenDropped = createTrace(root, "mixed");
		answeredThenDropped.write({ type: "request", request: 1 }); answeredThenDropped.write({ type: "response", request: 1, outputTokens: 4 });
		answeredThenDropped.write({ type: "request", request: 2 }); answeredThenDropped.write({ type: "model_error", request: 2, reason: "network", error: "ECONNRESET" });
		expect(infrastructureLoss([answeredThenDropped.dir])).toBeUndefined();
	});
});

describe("offline reconcile", () => {
	function saved(base: string, name: string, result: object | undefined, record: object | undefined) {
		const dir = path.join(base, "rtl-debug", name);
		mkdirSync(dir, { recursive: true });
		if (result) writeFileSync(path.join(dir, "result.json"), JSON.stringify(result));
		if (record) writeFileSync(path.join(dir, "run-record.json"), JSON.stringify(record));
	}
	const old = (verified: boolean, claimed: boolean) => ({ runId: "x", verdict: { claimed, verified, requiredChecks: ["regression"], deliveredRevision: REV, checkedRevisions: [REV] }, requests: { total: 3, incomplete: false } });
	const result = (privateVerdict: string, claim = "verified") => ({ task: "t", mode: "harness", verified: true, privateVerdict, claim, workflowStatus: "done", gates: [{ id: "regression", passed: true, revision: REV }], requiredChecks: ["regression"], deliveredRevision: REV });

	it("recomputes old records from the saved evidence, marks missing evidence unknown, and does not touch the old folder", () => {
		const input = path.join(root, "old");
		saved(path.join(input, "off-r1"), "t1", result("PASS"), old(true, true));
		saved(path.join(input, "off-r2"), "t2", result("FAIL"), old(true, true));
		saved(path.join(input, "off-r3"), "t3", undefined, old(true, true));
		saved(path.join(input, "off-r3"), "t4", { ...result("PASS", "unverified"), privateVerdict: undefined, verdict: "skipped: needs Vivado" }, old(false, false));
		const before = readFileSync(path.join(input, "off-r2", "rtl-debug", "t2", "run-record.json"), "utf8");
		const trials = reconcileRuns(input);
		const by = Object.fromEntries(trials.map(t => [`${t.trial}${t.task}`, t]));
		expect(by["1t"]).toMatchObject({ recordedVerified: true, verified: true, status: "verified" });
		expect(by["2t"]).toMatchObject({ recordedVerified: true, verified: false, falseClaim: true, status: "failed" });
		expect(by["3t3"]).toMatchObject({ verified: false, status: "unknown", independent: "missing" });
		expect(Object.values(by).find(t => t.reasons.some(r => /skipped/.test(r)))).toMatchObject({ verified: false, status: "unknown" });
		expect(readFileSync(path.join(input, "off-r2", "rtl-debug", "t2", "run-record.json"), "utf8")).toBe(before);
		expect(summarizeReconciled(trials)).toEqual([expect.objectContaining({ arm: "off", trials: 4, recordedVerified: 3, independentPass: 1, falseClaims: 1, verified: 1, verifiedFailures: 0, unknown: 2 })]);
		expect(reconciliationTable(summarizeReconciled(trials))).toContain("| off | 4 |");
	});

	it("replays the D2 diagnostic run: hints off 15 of 18 solved with 2 retained false claims, hints on 18 of 18", () => {
		const d2 = path.resolve(import.meta.dirname, "../../../runs/d2-20261209");
		if (!existsSync(path.join(d2, "off-r1"))) return; // the run folder is local and ignored by git
		const trials = reconcileRuns(d2, ["smoke"]);
		const summary = Object.fromEntries(summarizeReconciled(trials).map(s => [s.arm, s]));
		expect(summary.off).toMatchObject({ trials: 18, recordedVerified: 17, independentPass: 15, falseClaims: 2, verified: 15, verifiedFailures: 0, unknown: 0 });
		expect(summary.on).toMatchObject({ trials: 18, recordedVerified: 18, independentPass: 18, falseClaims: 0, verified: 18, verifiedFailures: 0 });
		expect(pairedFromReconciled(trials, "off", "on").control).toMatchObject({ verified: 15, falseClaims: 2 });
		expect(readdirSync(d2)).not.toContain("reconciled.json");
	});
});
