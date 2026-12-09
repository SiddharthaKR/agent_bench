import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildRunRecord, finalVerdict, gatedVerdict } from "../src/run-record.ts";
import { createTrace } from "../src/trace.ts";

let root: string;
beforeEach(() => { root = mkdtempSync(path.join(os.tmpdir(), "run-record-")); });
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("gatedVerdict", () => {
	const pass = (id: string, revision = "rev2") => ({ id, passed: true, revision });
	it("verifies a claim only when every required gate passed on the delivered revision", () => {
		expect(gatedVerdict({ claimed: true, required: ["sim", "lint"], gates: [pass("sim"), pass("lint")], deliveredRevision: "rev2" })).toEqual({ verified: true, reasons: [] });
	});
	it("withholds the verdict for a failed, missing or stale gate", () => {
		const failed = gatedVerdict({ claimed: true, required: ["sim"], gates: [{ id: "sim", passed: false, revision: "rev2" }], deliveredRevision: "rev2" });
		expect(failed.verified).toBe(false);
		expect(failed.reasons[0]).toContain("failed");
		const missing = gatedVerdict({ claimed: true, required: ["sim", "lint"], gates: [pass("sim")], deliveredRevision: "rev2" });
		expect(missing).toMatchObject({ verified: false });
		expect(missing.reasons[0]).toContain("lint has no result");
		const stale = gatedVerdict({ claimed: true, required: ["sim"], gates: [pass("sim", "rev1")], deliveredRevision: "rev2" });
		expect(stale.verified).toBe(false);
		expect(stale.reasons[0]).toContain("checked revision rev1");
		expect(gatedVerdict({ claimed: true, required: ["sim"], gates: [pass("sim")] }).verified).toBe(false);
	});
	it("uses the latest result of a gate, so a later failure overrides an earlier pass", () => {
		expect(gatedVerdict({ claimed: true, required: ["sim"], gates: [pass("sim"), { id: "sim", passed: false, revision: "rev2" }], deliveredRevision: "rev2" }).verified).toBe(false);
	});
	it("does not verify an unclaimed result", () => {
		expect(gatedVerdict({ claimed: false, required: ["sim"], gates: [pass("sim")], deliveredRevision: "rev2" })).toEqual({ verified: false, reasons: [] });
	});
});

describe("buildRunRecord", () => {
	function worker(options: { hints?: number; checks?: number; ended?: boolean; requests?: number }) {
		const t = createTrace(root, "w");
		for (let i = 1; i <= (options.requests ?? 2); i++) t.write({ type: "request", request: i });
		if (options.ended !== false) t.write({ type: "run_end", modelCalls: options.requests ?? 2, features: { errorHints: { enabled: true, delivered: options.hints ?? 0 }, compileAfterEdit: { enabled: true, checks: options.checks ?? 0 } } });
		return t.dir;
	}
	const base = { runId: "run-1", startedAt: "2026-12-09T00:00:00Z", server: "local", model: "qwen", terminalReason: "done" };

	it("records what each feature delivered, with zero delivered distinct from unknown", () => {
		const record = buildRunRecord({ ...base, flags: { errorHints: true, compileAfterEdit: true, cheapFirst: true }, attempts: [{ traceDir: worker({ hints: 0, checks: 3 }), strategy: "cheap first" }, { traceDir: worker({ hints: 0, checks: 1 }), strategy: "initial" }] });
		expect(record.features).toEqual({ errorHints: { enabled: true, delivered: 0 }, compileAfterEdit: { enabled: true, delivered: 4 }, cheapFirst: { enabled: true, delivered: 1 } });
		const killed = buildRunRecord({ ...base, flags: { errorHints: true }, attempts: [{ traceDir: worker({ ended: false }) }] });
		expect(killed.features.errorHints).toEqual({ enabled: true, delivered: null });
	});

	it("records the hint funnel with unknown stages left null", () => {
		const base2 = { ...base, attempts: [{ traceDir: worker({ hints: 0 }) }] };
		expect(buildRunRecord({ ...base2, flags: { errorHints: false } }).hintFunnel).toBeUndefined();
		expect(buildRunRecord({ ...base2, flags: { errorHints: true } }).hintFunnel).toEqual({ eligible: null, generated: null, delivered: null, relevantEdit: null, publicPass: null, independentPass: null });
		const counted = buildRunRecord({ ...base2, flags: { errorHints: true }, hintFunnel: { eligible: 2, generated: 1, delivered: 1, relevantEdit: 0, publicPass: true } });
		expect(counted.hintFunnel).toEqual({ eligible: 2, generated: 1, delivered: 1, relevantEdit: 0, publicPass: true, independentPass: null });
	});

	it("carries identity, hashes, budgets and the gated verdict, and counts requests from traces", () => {
		const record = buildRunRecord({
			...base, sourceHash: "s", fixtureHash: "f", promptHash: "p", configHash: "c", modelDigest: null,
			sampling: { temperature: 0.2, think: false, timeScale: 2 }, toolMode: "text", budgets: { maxSeconds: 120, maxTurns: 40 },
			attempts: [{ traceDir: worker({ requests: 5 }) }, { traceDir: worker({ requests: 5, ended: false }) }],
			claimed: true, requiredChecks: ["sim"], gates: [{ id: "sim", passed: true, revision: "old" }], deliveredRevision: "new", artifacts: ["workflow-state.json"],
		});
		expect(record).toMatchObject({ schema: 1, runId: "run-1", source: { sourceHash: "s", fixtureHash: "f" }, model: { server: "local", model: "qwen" }, toolMode: "text", budgets: { maxSeconds: 120, maxTurns: 40 }, terminalReason: "done", artifacts: ["workflow-state.json"] });
		expect(record.requests).toMatchObject({ total: 10, incomplete: false });
		expect(record.verdict).toMatchObject({ claimed: true, verified: false, checkedRevisions: ["old"], deliveredRevision: "new" });
		expect(record.verdict.reasons[0]).toContain("delivered");
	});
});

describe("finalVerdict", () => {
	const pass = (id: string) => ({ id, passed: true, revision: "rev2" });
	const base = { claimed: true, required: ["sim"], gates: [pass("sim")], deliveredRevision: "rev2" };
	const judge = (verdict: string | undefined, judged = "rev2") => ({ required: true, verdict, judgedRevision: judged, deliveredRevision: "rev2" });
	it("keeps the workflow claim and public result apart from the final verdict", () => {
		const failed = finalVerdict({ ...base, independent: judge("FAIL 4 mismatches") });
		expect(failed).toMatchObject({ claimed: true, publicVerified: true, independent: "fail", verified: false, falseClaim: true, status: "failed" });
		expect(finalVerdict({ ...base, independent: judge("PASS") })).toMatchObject({ verified: true, falseClaim: false, status: "verified" });
	});
	it("never verifies on missing, skipped, stale or unrecorded judge evidence", () => {
		for (const [independent, state] of [[judge(undefined), "missing"], [judge("skipped: needs Vivado"), "skipped"], [judge("PASS", "other"), "stale"], [{ required: true, verdict: "PASS" }, "stale"]] as const) {
			expect(finalVerdict({ ...base, independent })).toMatchObject({ verified: false, independent: state, status: "unknown" });
		}
	});
	it("accepts an unrecorded revision only when replaying old artifacts", () => {
		expect(finalVerdict({ ...base, independent: { required: true, verdict: "PASS", requireRevision: false } }).verified).toBe(true);
		expect(finalVerdict({ ...base, independent: { required: true, verdict: "PASS", judgedRevision: "x", deliveredRevision: "y", requireRevision: false } }).independent).toBe("stale");
	});
	it("a judge pass does not repair a failed or stale public gate", () => {
		expect(finalVerdict({ ...base, gates: [{ id: "sim", passed: false, revision: "rev2" }], independent: judge("PASS") })).toMatchObject({ verified: false, status: "failed" });
		expect(finalVerdict({ ...base, gates: [pass("sim")], deliveredRevision: "rev3", independent: judge("PASS") }).verified).toBe(false);
		expect(finalVerdict({ ...base, completed: false, independent: judge("PASS") }).verified).toBe(false);
	});
	it("without an independent judge the gated claim decides, as before", () => {
		expect(finalVerdict(base)).toMatchObject({ verified: true, independent: "not required", falseClaim: false });
		expect(finalVerdict({ ...base, claimed: false }).verified).toBe(false);
	});
	it("marks an infrastructure loss invalid, never verified", () => {
		expect(finalVerdict({ ...base, independent: judge("PASS"), invalid: "ECONNREFUSED" })).toMatchObject({ verified: false, status: "invalid" });
	});
});
