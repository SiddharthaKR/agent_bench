import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { finalVerdict, type GateResult, type IndependentState, type TrialStatus } from "../../../src/run-record.ts";
import { comparePaired, type PairedReport, type TrialRow } from "./run-report.ts";

/** One saved trial, as it was recorded and as the independent verdict reconciles it. */
export interface ReconciledTrial {
	folder: string;
	arm: string;
	task: string;
	trial: number;
	runId: string;
	/** `verified` as the saved run record said. Null when the record is missing or has no such field. */
	recordedVerified: boolean | null;
	/** The workflow's own claim, kept. */
	claim: string | null;
	publicVerified: boolean;
	privateVerdict: string | null;
	independent: IndependentState;
	verified: boolean;
	falseClaim: boolean;
	status: TrialStatus;
	reasons: string[];
	requests: number | null;
}

type Json = Record<string, any>;

function read(file: string): Json | undefined {
	try { return JSON.parse(readFileSync(file, "utf8")); } catch { return undefined; }
}

/** Reconcile one trial from its saved result and run record. Missing evidence gives status unknown, never verified. */
export function reconcileTrial(folder: string, result: Json | undefined, record: Json | undefined): ReconciledTrial {
	const name = path.basename(folder);
	const armDir = path.basename(path.dirname(path.dirname(folder)));
	const arm = /^(.*)-r\d+$/.exec(armDir)?.[1] ?? armDir;
	const trial = Number(/-r(\d+)$/.exec(armDir)?.[1] ?? /-(\d+)$/.exec(name)?.[1] ?? 1);
	const base = {
		folder, arm, task: String(result?.task ?? name), trial, runId: String(record?.runId ?? result?.runId ?? `${arm}-r${trial}-${name}`),
		recordedVerified: typeof record?.verdict?.verified === "boolean" ? record.verdict.verified as boolean : null,
		claim: typeof result?.claim === "string" ? result.claim as string : null,
		privateVerdict: typeof result?.privateVerdict === "string" ? result.privateVerdict as string : null,
		requests: record?.requests && !record.requests.incomplete ? record.requests.total as number : null,
	};
	if (!result) {
		return { ...base, publicVerified: false, independent: "missing", verified: false, falseClaim: false, status: "unknown", reasons: ["result.json is missing; the independent verdict cannot be recovered"] };
	}
	// A judge existed when the evaluator recorded its verdict, a workflow claim, or skipped the task for lack of a tool.
	const judged = base.privateVerdict !== null || base.claim !== null || (result.mode === "harness" && typeof result.verdict === "string" && result.verdict.startsWith("skipped"));
	const claimed = record?.verdict ? record.verdict.claimed === true : base.claim === "verified" || (!judged && result.verdict === "PASS");
	const gates: GateResult[] = Array.isArray(result.gates) ? result.gates : [];
	const required: string[] = record?.verdict?.requiredChecks ?? result.requiredChecks ?? [];
	const verdict = finalVerdict({
		claimed, required, gates, deliveredRevision: record?.verdict?.deliveredRevision ?? result.deliveredRevision,
		// Old artifacts never recorded the revision the judge read, so that part cannot be replayed.
		independent: judged ? { required: true, verdict: base.privateVerdict ?? (typeof result.verdict === "string" ? result.verdict : undefined), requireRevision: false } : undefined,
		completed: judged ? result.workflowStatus === "done" : undefined,
	});
	return { ...base, publicVerified: verdict.publicVerified, independent: verdict.independent, verified: verdict.verified, falseClaim: verdict.falseClaim, status: verdict.status, reasons: verdict.reasons };
}

function findTrialFolders(dir: string, skip: readonly string[], found: string[] = []): string[] {
	if (!existsSync(dir)) return found;
	let entries;
	try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return found; }
	if (entries.some(e => e.isFile() && (e.name === "result.json" || e.name === "run-record.json"))) { found.push(dir); return found; }
	for (const entry of entries) if (entry.isDirectory() && ![ "node_modules", "traces", "work", "build", "check", "judge", "factory-runtime", ...skip].includes(entry.name)) findTrialFolders(path.join(dir, entry.name), skip, found);
	return found;
}

/** Read every saved trial under `input`. Nothing is written. */
export function reconcileRuns(input: string, skip: readonly string[] = []): ReconciledTrial[] {
	return findTrialFolders(input, skip).sort().map(folder => reconcileTrial(folder, read(path.join(folder, "result.json")), read(path.join(folder, "run-record.json"))));
}

export interface ArmReconciliation {
	arm: string;
	trials: number;
	/** Records that said verified before reconciliation. */
	recordedVerified: number;
	/** The independent judge passed. */
	independentPass: number;
	/** Public gates verified a claim the judge rejected. */
	falseClaims: number;
	/** Reconciled final verified, and how many of those the judge did not pass (must be 0). */
	verified: number;
	verifiedFailures: number;
	unknown: number;
	invalid: number;
}

export function summarizeReconciled(trials: readonly ReconciledTrial[]): ArmReconciliation[] {
	return [...new Set(trials.map(t => t.arm))].sort().map(arm => {
		const list = trials.filter(t => t.arm === arm);
		return {
			arm, trials: list.length,
			recordedVerified: list.filter(t => t.recordedVerified === true).length,
			independentPass: list.filter(t => t.independent === "pass").length,
			falseClaims: list.filter(t => t.falseClaim).length,
			verified: list.filter(t => t.verified).length,
			verifiedFailures: list.filter(t => t.verified && t.privateVerdict !== null && t.privateVerdict !== "PASS").length,
			unknown: list.filter(t => t.status === "unknown").length,
			invalid: list.filter(t => t.status === "invalid").length,
		};
	});
}

export function reconciledRows(trials: readonly ReconciledTrial[]): TrialRow[] {
	return trials.map(t => ({
		runId: t.runId, arm: t.arm, task: t.task, trial: t.trial, verified: t.verified, requests: t.requests, seconds: null, tokens: null,
		...(t.status === "invalid" ? { invalid: true } : {}), ...(t.falseClaim ? { falseClaim: true } : {}), ...(t.status === "unknown" ? { unknown: true } : {}),
	}));
}

export function pairedFromReconciled(trials: readonly ReconciledTrial[], control: string, candidate: string): PairedReport {
	return comparePaired(reconciledRows(trials), control, candidate);
}

export function reconciliationTable(summary: readonly ArmReconciliation[]): string {
	const head = "| arm | trials | record said verified | independent pass | false claims | final verified | verified but judge failed | unknown | invalid |";
	return [head, head.replace(/[^|]/g, "-"), ...summary.map(s => `| ${s.arm} | ${s.trials} | ${s.recordedVerified} | ${s.independentPass} | ${s.falseClaims} | ${s.verified} | ${s.verifiedFailures} | ${s.unknown} | ${s.invalid} |`)].join("\n") + "\n";
}
