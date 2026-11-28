import { parseProblems } from "../../../../web/src/work/problems.ts";
import { lineHint } from "../../../../src/tools/compile.ts";
import type {
	CategorySummaryRow,
	DeltaRow,
	FailureBreakdown,
	FailureCategory,
	FailureType,
	LevelName,
	ModeName,
	PairedComparisonRow,
	ReportData,
	SuiteName,
	SummaryRow,
	TaskRecord,
} from "./types.ts";

export interface FailureTypeInput {
	verdict: string;
	log?: string;
	endedByTime?: boolean;
	traceReason?: string;
	answerCode?: string;
}

export function classifyFailureType(input: FailureTypeInput): FailureType {
	const v = input.verdict.toUpperCase();
	if (input.endedByTime || v === "TIME" || input.traceReason === "time") return "timeout";
	if (v === "NO_FILE") return "no-answer";
	if (input.traceReason && /^(?:limit|max_calls|tool_limit|turns)$/i.test(input.traceReason)) return "limit";
	if (v === "COMPILE_ERROR") {
		if (input.answerCode !== undefined && input.answerCode.trim() === "") return "no-answer";
		return "compile";
	}
	if (v === "MISMATCH") return "mismatch";
	if (v === "FAIL") {
		if (input.log && /^COMPILE_ERROR\b/m.test(input.log)) return "compile";
		return "mismatch";
	}
	if (input.answerCode !== undefined && input.answerCode.trim() === "" && !input.log?.trim()) return "no-answer";
	return "other";
}

export function classifyFailureCategory(errorText: string, code: string, failureType?: FailureType): FailureCategory {
	if (failureType === "timeout") return "timeout";
	const text = `${errorText}\n${code}`;

	if (/\b(?:width|WIDTH|truncat|expects \d+ bits|bits? vs \d+ bits?|shift by)\b/i.test(errorText) || /<<\s*(?:32|16|8)\b/.test(code) && /\bwidth\b/i.test(errorText)) {
		return "width truncation";
	}
	if (/CASEINCOMPLETE|case values not covered|missing default/i.test(errorText) || (/\bcase\s*\(/.test(code) && !/\bdefault\s*:/.test(code) && /case/i.test(errorText))) {
		return "missing default in a case";
	}
	if (/\bLATCH\b|latch inferred|inferred latch/i.test(errorText)) {
		return "latch inferred";
	}
	if (/\bBLKSEQ\b|blocking assignment in sequential|non-blocking/i.test(errorText) || (/always\s*@\s*\(\s*(?:posedge|negedge)/.test(code) && /blocking/i.test(errorText))) {
		return "blocking vs non-blocking in a clocked block";
	}
	if (/\breset\b/i.test(errorText) && /\b(?:polarity|active|negedge|posedge|rst_n|reset_n|mismatch)\b/i.test(text)) {
		return "reset polarity";
	}
	if (/not a port|port\s+['"`]?[\w]+['"`]?\s+is not|port .*not|missing port/i.test(errorText)) {
		return "wrong port name";
	}
	if (/Unable to bind|not declared|undeclared|unknown identifier/i.test(errorText)) {
		return "undeclared signal";
	}
	if (/syntax error|malformed statement|invalid module item|Syntax in assignment|Parser error/i.test(errorText)) {
		return "syntax";
	}
	if (/\boff[- ]by[- ]one\b|counter/i.test(errorText) && /\b(?:mismatch|off|count|compare|==|>=|<=)\b/i.test(text)) {
		return "off-by-one in a counter compare";
	}
	if (/\btimeout\b|timed out/i.test(errorText)) {
		return "timeout";
	}
	return "other";
}

export interface ExtractedError {
	file: string;
	line: number;
	message: string;
	formatted: string;
	hint?: string;
}

export function extractFirstError(log: string): ExtractedError | undefined {
	if (!log.trim()) return undefined;
	const problems = parseProblems(log, "judge");
	const first = problems.find((p) => p.severity === "error") ?? problems[0];
	if (!first) return undefined;
	const loc = first.file ? `${first.file}:${first.line}` : "";
	const raw = loc ? `${loc}: ${first.message}` : first.message;
	const formatted = raw.replace(/\s+/g, " ").trim().slice(0, 160);
	return {
		file: first.file,
		line: first.line,
		message: first.message,
		formatted,
		hint: lineHint(first.message),
	};
}

export interface MismatchDetail {
	detail: string;
	signal?: string;
}

export function extractMismatchDetails(suite: SuiteName, log: string): MismatchDetail | undefined {
	const lines = log.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
	if (!lines.length) return undefined;

	if (suite === "verilog-eval") {
		const mm = lines.find((l) => /^Mismatches:\s*\d+\s+in\s+\d+\s+samples/i.test(l));
		const sigLine = lines.find((l) => /Output\s+['"`]?([A-Za-z_]\w*)['"`]?\s+has\b/i.test(l));
		const sigMatch = sigLine ? /Output\s+['"`]?([A-Za-z_]\w*)['"`]?\s+has\b/i.exec(sigLine) : null;
		const signal = sigMatch?.[1];
		if (mm) {
			return {
				detail: signal ? `${mm} (output ${signal})` : mm,
				signal,
			};
		}
	}

	if (suite === "rtllm") {
		const err = lines.find((l) => /\b(?:error|fail|failed|mismatch|wrong|expected|got)\b/i.test(l));
		if (err) return { detail: err.slice(0, 160), signal: undefined };
	}

	if (suite === "project") {
		const fail = lines.find((l) => /^FAIL\b/i.test(l) || /\bFAIL\b/.test(l));
		if (fail) return { detail: fail.slice(0, 160), signal: undefined };
	}

	const generic = lines.find((l) => /\b(?:error|fail|mismatch|AssertionError)\b/i.test(l)) ?? lines[0];
	return generic ? { detail: generic.slice(0, 160), signal: undefined } : undefined;
}

export interface CodeWindowLine {
	lineNumber: number;
	text: string;
	highlight: boolean;
}

export interface CodeWindowResult {
	lines: CodeWindowLine[];
}

export function codeWindow(code: string, targetLine: number, size = 10): CodeWindowResult {
	const all = code.split(/\r?\n/);
	if (all.length === 0) return { lines: [] };
	const clamped = Math.max(1, Math.min(all.length, targetLine));
	const halfBefore = Math.floor(size / 2);
	let start = Math.max(1, clamped - halfBefore);
	let end = Math.min(all.length, start + size - 1);
	if (end - start + 1 < size) {
		start = Math.max(1, end - size + 1);
	}
	const lines: CodeWindowLine[] = [];
	for (let ln = start; ln <= end; ln++) {
		lines.push({
			lineNumber: ln,
			text: all[ln - 1] ?? "",
			highlight: ln === clamped,
		});
	}
	return { lines };
}

export function highlightSignalAssignments(code: string, signalName: string): number[] {
	if (!signalName || !/^[A-Za-z_]\w*$/.test(signalName)) return [];
	const escaped = signalName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const re = new RegExp(`(?:\\bassign\\s+${escaped}\\b|\\b${escaped}\\s*<?=)`);
	const lines = code.split(/\r?\n/);
	const hits: number[] = [];
	for (let i = 0; i < lines.length; i++) {
		if (re.test(lines[i]!)) hits.push(i + 1);
	}
	return hits;
}

function mean(values: number[]): number | undefined {
	if (!values.length) return undefined;
	return values.reduce((a, b) => a + b, 0) / values.length;
}

function median(sorted: number[]): number {
	if (!sorted.length) return 0;
	const mid = Math.floor(sorted.length / 2);
	return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

function p95(sorted: number[]): number {
	if (!sorted.length) return 0;
	const idx = Math.max(0, Math.ceil(0.95 * sorted.length) - 1);
	return sorted[idx]!;
}

function definedNumbers(records: TaskRecord[], pick: (r: TaskRecord) => number | undefined): number[] {
	const out: number[] = [];
	for (const r of records) {
		const v = pick(r);
		if (v !== undefined && Number.isFinite(v)) out.push(v);
	}
	return out;
}

export function summarizeReport(records: TaskRecord[]): ReportData {
	const groups = new Map<string, TaskRecord[]>();
	for (const rec of records) {
		const key = `${rec.suite}\t${rec.server}\t${rec.mode}`;
		const arr = groups.get(key) ?? [];
		arr.push(rec);
		groups.set(key, arr);
	}

	const summary: SummaryRow[] = [];
	for (const [, group] of [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
		const first = group[0]!;
		const attempts = new Set(group.map((r) => r.attempt));
		const runs = attempts.size;
		const passed = group.filter((r) => r.pass).length;
		const total = group.length;
		const passPct = total > 0 ? (100 * passed) / total : 0;

		// pass@1 averaged over repeats: average pass rate per attempt
		const perAttemptRates: number[] = [];
		for (const att of attempts) {
			const attRows = group.filter((r) => r.attempt === att);
			if (attRows.length > 0) {
				perAttemptRates.push((100 * attRows.filter((r) => r.pass).length) / attRows.length);
			}
		}
		const passAt1Pct = mean(perAttemptRates) ?? passPct;

		const failures: FailureBreakdown = { compile: 0, mismatch: 0, timeout: 0, noAnswer: 0, limit: 0, other: 0 };
		for (const r of group) {
			if (r.pass) continue;
			switch (r.failureType ?? "other") {
				case "compile": failures.compile++; break;
				case "mismatch": failures.mismatch++; break;
				case "timeout": failures.timeout++; break;
				case "no-answer": failures.noAnswer++; break;
				case "limit": failures.limit++; break;
				default: failures.other++; break;
			}
		}

		const times = group.map((r) => r.seconds).filter((n) => Number.isFinite(n)).sort((a, b) => a - b);
		const isLoopMode = first.mode === "harness" || first.mode === "cheap";
		const firstTryPassed = group.filter((r) => r.firstTryPass).length;
		const firstTryPct = total > 0 ? (100 * firstTryPassed) / total : 0;
		const fixedByLoopCount = isLoopMode ? group.filter((r) => r.pass && r.fixedByLoop).length : undefined;
		const fixedByLoopPct = isLoopMode && fixedByLoopCount !== undefined
			? (passed > 0 ? (100 * fixedByLoopCount) / passed : 0)
			: undefined;

		const ttftVals = definedNumbers(group, (r) => r.ttftS).sort((a, b) => a - b);
		const genTokVals = definedNumbers(group, (r) => r.genTokPerSec).sort((a, b) => a - b);
		const outTokAll = definedNumbers(group, (r) => r.tokensOut);
		const outTokPassing = definedNumbers(group.filter((r) => r.pass), (r) => r.tokensOut);
		const totalOutTok = outTokAll.reduce((a, b) => a + b, 0);
		const tokPerPass = passed > 0 && outTokAll.length > 0 ? totalOutTok / passed : undefined;
		const meanTokPerPassAttempt = mean(outTokPassing);
		const hasRunawayInfo = group.some((r) => r.runaway !== undefined);
		const runaways = hasRunawayInfo ? group.filter((r) => r.runaway === true).length : undefined;

		const byTask = new Map<string, TaskRecord[]>();
		for (const r of group) {
			const list = byTask.get(r.task) ?? [];
			list.push(r);
			byTask.set(r.task, list);
		}
		const flippedTasks: string[] = [];
		for (const [taskName, taskRows] of byTask.entries()) {
			if (taskRows.length > 1 && taskRows.some((r) => r.pass) && taskRows.some((r) => !r.pass)) {
				flippedTasks.push(taskName);
			}
		}
		flippedTasks.sort();

		summary.push({
			suite: first.suite,
			server: first.server,
			model: first.model,
			mode: first.mode,
			runs,
			passed,
			total,
			passPct,
			passAt1Pct,
			firstTryPassed,
			firstTryPct,
			failures,
			meanSeconds: mean(times) ?? 0,
			medianSeconds: median(times),
			p95Seconds: p95(times),
			meanModelCalls: mean(definedNumbers(group, (r) => r.modelCalls)),
			meanToolCalls: mean(definedNumbers(group, (r) => r.toolCalls)),
			meanTokensIn: mean(definedNumbers(group, (r) => r.tokensIn)),
			meanTokensOut: mean(outTokAll),
			meanTokensPerSec: mean(definedNumbers(group, (r) => r.tokensPerSec)),
			medianTtftS: ttftVals.length ? median(ttftVals) : undefined,
			medianGenTokPerSec: genTokVals.length ? median(genTokVals) : undefined,
			tokPerPass,
			meanTokPerPassAttempt,
			runaways,
			flipCount: flippedTasks.length,
			flippedTasks,
			fixedByLoopCount,
			fixedByLoopPct,
		});
	}

	// Side-by-side raw vs harness delta per suite × server
	const deltas: DeltaRow[] = [];
	const pairs = new Map<string, { raw?: SummaryRow; harness?: SummaryRow }>();
	for (const row of summary) {
		if (row.mode !== "raw" && row.mode !== "harness") continue;
		const key = `${row.suite}\t${row.server}`;
		const entry = pairs.get(key) ?? {};
		entry[row.mode] = row;
		pairs.set(key, entry);
	}
	for (const [, pair] of [...pairs.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
		if (!pair.raw || !pair.harness) continue;
		deltas.push({
			suite: pair.raw.suite,
			server: pair.raw.server,
			rawPassed: pair.raw.passed,
			rawTotal: pair.raw.total,
			harnessPassed: pair.harness.passed,
			harnessTotal: pair.harness.total,
			passDelta: pair.harness.passed - pair.raw.passed,
			firstTryDelta: pair.harness.firstTryPassed - pair.raw.firstTryPassed,
			timeRatio: pair.raw.meanSeconds > 0 ? pair.harness.meanSeconds / pair.raw.meanSeconds : undefined,
			tokPerPassRatio: pair.raw.tokPerPass && pair.raw.tokPerPass > 0 && pair.harness.tokPerPass !== undefined
				? pair.harness.tokPerPass / pair.raw.tokPerPass
				: undefined,
		});
	}

	// Top failure kinds per suite × mode
	const catGroups = new Map<string, { suite: SuiteName; mode: ModeName; map: Map<FailureCategory, number>; total: number }>();
	for (const r of records) {
		if (r.pass) continue;
		const key = `${r.suite}\t${r.mode}`;
		let entry = catGroups.get(key);
		if (!entry) {
			entry = { suite: r.suite, mode: r.mode, map: new Map(), total: 0 };
			catGroups.set(key, entry);
		}
		const cat = r.failureCategory ?? "other";
		entry.map.set(cat, (entry.map.get(cat) ?? 0) + 1);
		entry.total++;
	}
	const topCategories: CategorySummaryRow[] = [...catGroups.values()]
		.sort((a, b) => `${a.suite}\t${a.mode}`.localeCompare(`${b.suite}\t${b.mode}`))
		.map((entry) => ({
			suite: entry.suite,
			mode: entry.mode,
			totalFailures: entry.total,
			counts: [...entry.map.entries()]
				.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
				.map(([category, count]) => ({ category, count })),
		}));

	const paired = pairVerdicts(
		records.filter((r) => r.mode === "raw"),
		records.filter((r) => r.mode === "harness"),
	);

	return {
		generatedAt: new Date().toISOString(),
		records,
		summary,
		deltas,
		paired,
		topCategories,
	};
}

function isSkippedVerdict(verdict: string): boolean {
	return /^(skip|skipped)$/i.test(verdict.trim());
}

/** Pair verdicts between two runs by suite, split (level), server, model, task and attempt. */
export function pairVerdicts(
	baselineRecords: TaskRecord[],
	candidateRecords: TaskRecord[],
): PairedComparisonRow[] {
	interface GroupBucket {
		suite: SuiteName;
		level: LevelName;
		server: string;
		model: string;
		baseMap: Map<string, TaskRecord[]>;
		candMap: Map<string, TaskRecord[]>;
	}

	const groups = new Map<string, GroupBucket>();
	const getBucket = (r: TaskRecord): GroupBucket => {
		const gk = `${r.suite}\t${r.level}\t${r.server}\t${r.model}`;
		let b = groups.get(gk);
		if (!b) {
			b = {
				suite: r.suite,
				level: r.level,
				server: r.server,
				model: r.model,
				baseMap: new Map(),
				candMap: new Map(),
			};
			groups.set(gk, b);
		}
		return b;
	};

	const pushToMap = (map: Map<string, TaskRecord[]>, r: TaskRecord) => {
		const tk = `${r.task}\t${r.attempt}`;
		const list = map.get(tk);
		if (list) list.push(r);
		else map.set(tk, [r]);
	};

	for (const r of baselineRecords) pushToMap(getBucket(r).baseMap, r);
	for (const r of candidateRecords) pushToMap(getBucket(r).candMap, r);

	const rows: PairedComparisonRow[] = [];
	for (const [, g] of [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
		const heldout = g.level === "held-out";
		let bothPassed = 0;
		let bothFailed = 0;
		let wins = 0;
		let losses = 0;
		let unmatchedBaseline = 0;
		let unmatchedCandidate = 0;
		let skipped = 0;
		const winTasks: string[] = [];
		const lossTasks: string[] = [];
		const unmatchedTasks: string[] = [];
		const skippedTasks: string[] = [];

		const keys = [...new Set([...g.baseMap.keys(), ...g.candMap.keys()])].sort();
		for (const tk of keys) {
			const baseList = g.baseMap.get(tk) ?? [];
			const candList = g.candMap.get(tk) ?? [];
			const pairedCount = Math.min(baseList.length, candList.length);

			for (let i = 0; i < pairedCount; i++) {
				const base = baseList[i]!;
				const cand = candList[i]!;
				const label = `${base.task}#${base.attempt}`;
				if (isSkippedVerdict(base.verdict) || isSkippedVerdict(cand.verdict)) {
					skipped++;
					if (!heldout) skippedTasks.push(label);
					continue;
				}
				if (base.pass && cand.pass) {
					bothPassed++;
				} else if (!base.pass && !cand.pass) {
					bothFailed++;
				} else if (!base.pass && cand.pass) {
					wins++;
					if (!heldout) winTasks.push(label);
				} else {
					losses++;
					if (!heldout) lossTasks.push(label);
				}
			}

			for (let i = pairedCount; i < baseList.length; i++) {
				const base = baseList[i]!;
				const label = `${base.task}#${base.attempt}`;
				if (isSkippedVerdict(base.verdict)) {
					skipped++;
					if (!heldout) skippedTasks.push(label);
				} else {
					unmatchedBaseline++;
					if (!heldout) unmatchedTasks.push(`${base.mode}:${label}`);
				}
			}

			for (let i = pairedCount; i < candList.length; i++) {
				const cand = candList[i]!;
				const label = `${cand.task}#${cand.attempt}`;
				if (isSkippedVerdict(cand.verdict)) {
					skipped++;
					if (!heldout) skippedTasks.push(label);
				} else {
					unmatchedCandidate++;
					if (!heldout) unmatchedTasks.push(`${cand.mode}:${label}`);
				}
			}
		}

		const pairedTotal = bothPassed + bothFailed + wins + losses;
		const row: PairedComparisonRow = {
			suite: g.suite,
			level: g.level,
			server: g.server,
			model: g.model,
			bothPassed,
			bothFailed,
			wins,
			losses,
			pairedTotal,
			netDelta: wins - losses,
			unmatchedBaseline,
			unmatchedCandidate,
			skipped,
		};
		if (!heldout) {
			if (winTasks.length) row.winTasks = winTasks;
			if (lossTasks.length) row.lossTasks = lossTasks;
			if (unmatchedTasks.length) row.unmatchedTasks = unmatchedTasks;
			if (skippedTasks.length) row.skippedTasks = skippedTasks;
		}
		rows.push(row);
	}

	return rows;
}
