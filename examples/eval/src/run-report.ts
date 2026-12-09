import type { RunRecord } from "../../../src/run-record.ts";

/** One scheduled trial. `verified` is the gated verdict from the run record, never the solver's own claim. */
export interface TrialRow {
	runId: string;
	arm: string;
	task: string;
	trial: number;
	verified: boolean;
	/** Verified on the first attempt, before any retry. Reported separately from success within budget. */
	firstAttempt?: boolean;
	/** Null means unknown (incomplete evidence), never zero. */
	requests: number | null;
	seconds: number | null;
	tokens: number | null;
	/** Lost to infrastructure (server down, host crash). Excluded from the denominator and listed. A timeout is not infrastructure loss. */
	invalid?: boolean;
	/** The workflow's public gates verified a claim the independent judge rejected. Kept for false-success analysis. */
	falseClaim?: boolean;
	/** Required evidence (the independent verdict) was missing, skipped or stale: not a solve, not a clean failure either. */
	unknown?: boolean;
}

export function rowFromRecord(record: RunRecord, extra: { arm: string; task: string; trial: number; seconds?: number; firstAttempt?: boolean; invalid?: boolean }): TrialRow {
	return {
		runId: record.runId, arm: extra.arm, task: extra.task, trial: extra.trial,
		verified: record.verdict.verified,
		...(extra.firstAttempt !== undefined ? { firstAttempt: extra.firstAttempt } : {}),
		requests: record.requests.incomplete ? null : record.requests.total,
		seconds: extra.seconds ?? null,
		tokens: record.requests.outputTokens,
		...(extra.invalid || record.verdict.status === "invalid" ? { invalid: true } : {}),
		...(record.verdict.falseClaim ? { falseClaim: true } : {}),
		...(record.verdict.status === "unknown" ? { unknown: true } : {}),
	};
}

export interface ArmSummary {
	arm: string;
	scheduled: number;
	valid: number;
	verified: number;
	/** Valid trials whose public gates passed but the independent judge failed. */
	falseClaims: number;
	/** Valid trials whose required evidence was missing, skipped or stale. Never counted as solved. */
	unknown: number;
	firstAttempt: number | null;
	distinctTasks: number;
	invalidRunIds: string[];
	totalRequests: number | null;
	totalSeconds: number | null;
	totalTokens: number | null;
	requestsPerSolve: number | null;
}

export interface PairedReport {
	control: ArmSummary;
	candidate: ArmSummary;
	/** Per task, majority of valid trials (strictly more than half verified). */
	tasks: { task: string; control: { passed: number; valid: number; outcome: boolean }; candidate: { passed: number; valid: number; outcome: boolean }; category: "both pass" | "gained" | "lost" | "both fail" }[];
	excludedTasks: string[];
	counts: { bothPass: number; gained: number; lost: number; bothFail: number };
	/** Gains over control failures; null when the control failed nothing. */
	recoveryRate: number | null;
	/** Two-sided exact sign test on gained versus lost task outcomes; null when there are no discordant tasks. */
	signTestP: number | null;
	medianRequestsOnCommonSolves: { control: number | null; candidate: number | null };
}

const median = (values: number[]): number | null => {
	if (!values.length) return null;
	const sorted = [...values].sort((a, b) => a - b);
	const mid = Math.floor(sorted.length / 2);
	return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
};
/** Sum, or null when any value is unknown. */
const sumKnown = (values: (number | null)[]): number | null => values.some(v => v === null) ? null : (values as number[]).reduce((a, b) => a + b, 0);

export function exactSignTestP(gained: number, lost: number): number | null {
	const n = gained + lost;
	if (!n) return null;
	const k = Math.min(gained, lost);
	let tail = 0;
	let choose = 1; // C(n, 0)
	for (let i = 0; i <= k; i++) { tail += choose; choose = choose * (n - i) / (i + 1); }
	return Math.min(1, 2 * tail / 2 ** n);
}

function summarize(arm: string, rows: TrialRow[]): ArmSummary {
	const valid = rows.filter(r => !r.invalid);
	const solved = valid.filter(r => r.verified);
	const requests = sumKnown(valid.map(r => r.requests));
	return {
		arm, scheduled: rows.length, valid: valid.length, verified: solved.length,
		falseClaims: valid.filter(r => r.falseClaim).length, unknown: valid.filter(r => r.unknown).length,
		firstAttempt: valid.every(r => r.firstAttempt !== undefined) ? valid.filter(r => r.firstAttempt && r.verified).length : null,
		distinctTasks: new Set(valid.map(r => r.task)).size,
		invalidRunIds: rows.filter(r => r.invalid).map(r => r.runId),
		totalRequests: requests,
		totalSeconds: sumKnown(valid.map(r => r.seconds)),
		totalTokens: sumKnown(valid.map(r => r.tokens)),
		requestsPerSolve: requests !== null && solved.length ? requests / solved.length : null,
	};
}

/** Pair two arms by task. The order of rows and of the two arms in the data does not change the counts. */
export function comparePaired(rows: readonly TrialRow[], control: string, candidate: string): PairedReport {
	const seen = new Set<string>();
	for (const row of rows) {
		if (seen.has(row.runId)) throw new Error(`Duplicate run id ${row.runId}.`);
		seen.add(row.runId);
	}
	const arms = (name: string) => rows.filter(r => r.arm === name);
	const byTask = (list: TrialRow[]) => {
		const map = new Map<string, TrialRow[]>();
		for (const row of list) map.set(row.task, [...(map.get(row.task) ?? []), row]);
		return map;
	};
	const left = byTask(arms(control)), right = byTask(arms(candidate));
	const tasks: PairedReport["tasks"] = [];
	const excluded: string[] = [];
	const common: { control: number[]; candidate: number[] } = { control: [], candidate: [] };
	let unknownCommon = false;
	for (const task of [...new Set([...left.keys(), ...right.keys()])].sort()) {
		const outcome = (list: TrialRow[] | undefined) => {
			const valid = (list ?? []).filter(r => !r.invalid);
			const passed = valid.filter(r => r.verified).length;
			return { passed, valid: valid.length, outcome: passed * 2 > valid.length };
		};
		const c = outcome(left.get(task)), d = outcome(right.get(task));
		if (!c.valid || !d.valid) { excluded.push(task); continue; }
		const category = c.outcome && d.outcome ? "both pass" : d.outcome ? "gained" : c.outcome ? "lost" : "both fail";
		tasks.push({ task, control: c, candidate: d, category });
		if (category === "both pass") {
			const mean = (list: TrialRow[]) => {
				const solved = list.filter(r => !r.invalid && r.verified);
				if (solved.some(r => r.requests === null)) { unknownCommon = true; return null; }
				return solved.reduce((s, r) => s + r.requests!, 0) / solved.length;
			};
			const a = mean(left.get(task)!), b = mean(right.get(task)!);
			if (a !== null && b !== null) { common.control.push(a); common.candidate.push(b); }
		}
	}
	const count = (category: PairedReport["tasks"][number]["category"]) => tasks.filter(t => t.category === category).length;
	const counts = { bothPass: count("both pass"), gained: count("gained"), lost: count("lost"), bothFail: count("both fail") };
	const controlFailures = counts.gained + counts.bothFail;
	return {
		control: summarize(control, arms(control)), candidate: summarize(candidate, arms(candidate)),
		tasks, excludedTasks: excluded, counts,
		recoveryRate: controlFailures ? counts.gained / controlFailures : null,
		signTestP: exactSignTestP(counts.gained, counts.lost),
		medianRequestsOnCommonSolves: unknownCommon ? { control: null, candidate: null } : { control: median(common.control), candidate: median(common.candidate) },
	};
}
