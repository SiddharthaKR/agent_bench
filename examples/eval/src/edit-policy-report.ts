// E1 analysis: compare two edit policies on the same tasks. Pure functions plus thin file readers.
// Everything derives from artifacts a finished trial already leaves behind (result.json, run-record.json,
// workflow-state.json, factory-runtime/*/trace.jsonl, work/<file>). Reference edits are read for OFFLINE
// analysis only (the "unrelated lines" measure) and never reach a solver.
import fs from "node:fs";
import path from "node:path";
import { comparePaired, exactSignTestP, type TrialRow } from "./run-report.ts";

// ---------------------------------------------------------------- line diff

export interface Hunk {
	/** First removed line (1-based) in the old file. For a pure insertion this is the line after the gap. */
	oldStart: number;
	oldCount: number;
	newCount: number;
}
export interface LineDiff { added: number; removed: number; hunks: Hunk[] }

const norm = (line: string) => line.replace(/\s+$/, "");
export function toLines(text: string): string[] {
	const t = text.replace(/\r\n?/g, "\n");
	if (t === "") return [];
	return (t.endsWith("\n") ? t.slice(0, -1) : t).split("\n");
}

/** Longest-common-subsequence line diff. Trailing whitespace and line endings are ignored. */
export function diffLines(oldLines: readonly string[], newLines: readonly string[]): LineDiff {
	const a = oldLines.map(norm), b = newLines.map(norm);
	let lo = 0;
	while (lo < a.length && lo < b.length && a[lo] === b[lo]) lo++;
	let ea = a.length, eb = b.length;
	while (ea > lo && eb > lo && a[ea - 1] === b[eb - 1]) { ea--; eb--; }
	const m = ea - lo, n = eb - lo;
	// dp[i][j] = LCS length of a[lo+i..ea) and b[lo+j..eb)
	const dp: Uint32Array[] = Array.from({ length: m + 1 }, () => new Uint32Array(n + 1));
	for (let i = m - 1; i >= 0; i--) for (let j = n - 1; j >= 0; j--) {
		dp[i]![j] = a[lo + i] === b[lo + j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
	}
	const hunks: Hunk[] = [];
	let added = 0, removed = 0;
	let i = 0, j = 0;
	let open: Hunk | undefined;
	const close = () => { if (open) { hunks.push(open); open = undefined; } };
	while (i < m || j < n) {
		if (i < m && j < n && a[lo + i] === b[lo + j]) { close(); i++; j++; continue; }
		const takeDelete = i < m && (j >= n || dp[i + 1]![j]! >= dp[i]![j + 1]!);
		open ??= { oldStart: lo + i + 1, oldCount: 0, newCount: 0 };
		if (takeDelete) { open.oldCount++; removed++; i++; } else { open.newCount++; added++; j++; }
	}
	close();
	return { added, removed, hunks };
}

/** A modified line counts once: size of a change is max(added, removed). */
export const changedLines = (d: LineDiff): number => d.hunks.reduce((s, h) => s + Math.max(h.oldCount, h.newCount), 0);

// ---------------------------------------------------------------- reference ranges (offline only)

export type LineRange = [number, number];
export interface ReferenceRanges { ranges: LineRange[]; located: boolean; reason?: string }

/** Locate each reference [old, new] pair's `old` text in the fixture. Not locatable means unknown, never zero. */
export function referenceRanges(fixtureText: string, edits: unknown): ReferenceRanges {
	const fixture = fixtureText.replace(/\r\n?/g, "\n");
	if (!Array.isArray(edits) || !edits.length) return { ranges: [], located: false, reason: "reference edits missing or empty" };
	const ranges: LineRange[] = [];
	for (const edit of edits) {
		if (!Array.isArray(edit) || typeof edit[0] !== "string" || !edit[0]) return { ranges: [], located: false, reason: "reference edit is not an [old, new] text pair" };
		const at = fixture.indexOf(edit[0]);
		if (at < 0) return { ranges: [], located: false, reason: "reference text not found in the fixture" };
		const first = fixture.slice(0, at).split("\n").length;
		ranges.push([first, first + edit[0].replace(/\n$/, "").split("\n").length - 1]);
	}
	return { ranges, located: true };
}

/** A hunk is related when it overlaps (or, for a pure insertion, touches) a reference range. Counts whole hunks. */
export function relatedSplit(d: LineDiff, ref: ReferenceRanges): { related: number; unrelated: number } | null {
	if (!ref.located) return null;
	let related = 0, unrelated = 0;
	for (const h of d.hunks) {
		const size = Math.max(h.oldCount, h.newCount);
		const from = h.oldStart, to = h.oldCount ? h.oldStart + h.oldCount - 1 : h.oldStart - 1; // empty span for insertion
		const hit = ref.ranges.some(([s, e]) => h.oldCount ? from <= e && to >= s : from >= s && from <= e + 1);
		if (hit) related += size; else unrelated += size;
	}
	return { related, unrelated };
}

// ---------------------------------------------------------------- traces

export interface TraceEvent { type?: string; [key: string]: unknown }

export function traceFiles(trialDir: string): string[] {
	const found: string[] = [];
	const walk = (d: string) => {
		if (!fs.existsSync(d)) return;
		for (const e of fs.readdirSync(d, { withFileTypes: true })) {
			const p = path.join(d, e.name);
			if (e.isDirectory()) { if (["candidate", "jobs", "work", "best"].includes(e.name)) continue; walk(p); }
			else if (e.name === "trace.jsonl") found.push(p);
		}
	};
	walk(path.join(trialDir, "factory-runtime")); walk(path.join(trialDir, "traces"));
	return found.sort();
}

export function readTrace(file: string): TraceEvent[] {
	const events: TraceEvent[] = [];
	for (const line of fs.readFileSync(file, "utf8").split("\n")) {
		if (!line.trim()) continue;
		try { events.push(JSON.parse(line) as TraceEvent); } catch { /* a torn last line is ignored */ }
	}
	return events;
}

export interface EditRecord {
	tool: "write_file" | "replace_lines";
	/** Method the evaluator saw: the trace's own edit method when present, else the tool name. */
	method: string;
	path: string;
	outcome: "accepted" | "refused" | "failed";
	added: number | null;
	removed: number | null;
	/** max(added, removed) against the previous known text of the file; null when unknown. */
	changed: number | null;
}

export interface TraceStats {
	requests: number;
	responses: number;
	outputTokens: number | null;
	toolCalls: number;
	toolsByName: Record<string, number>;
	/** Calls the protocol could not read (tool invalid_call). A refused or failed tool result is not one. */
	invalidCalls: number;
	/** Tool results that reported failure for a call that was read, and those among them refused by an edit policy. */
	failedCalls: number;
	deniedCalls: number;
	edits: EditRecord[];
	/** Replayed text of every file the edits touched (starting from the fixture). */
	replayed: Record<string, string>;
	/** Optional run_start fields about the edit policy (names are not assumed). */
	policyFields: Record<string, unknown>;
}

const isEditTool = (t: unknown): t is "write_file" | "replace_lines" => t === "write_file" || t === "replace_lines";

/** Walk trace events in order, pairing each tool_call with the next tool_result of the same tool. */
export function analyseTraces(traces: TraceEvent[][], fixtures: Record<string, string>): TraceStats {
	const state: Record<string, string> = { ...fixtures };
	const stats: TraceStats = { requests: 0, responses: 0, outputTokens: 0, toolCalls: 0, toolsByName: {}, invalidCalls: 0, failedCalls: 0, deniedCalls: 0, edits: [], replayed: state, policyFields: {} };
	for (const events of traces) {
		let pending: { tool: string; args: Record<string, unknown>; content?: string }[] = [];
		for (const e of events) {
			if (e.type === "run_start") {
				for (const [k, v] of Object.entries(e)) if (/edit.?policy|fallback|editTools/i.test(k) && !(k in stats.policyFields)) stats.policyFields[k] = v;
			} else if (e.type === "request") stats.requests++;
			else if (e.type === "response") { stats.responses++; if (typeof e.outputTokens === "number") { if (stats.outputTokens !== null) stats.outputTokens += e.outputTokens; } else stats.outputTokens = null; }
			else if (e.type === "tool_call") {
				stats.toolCalls++;
				const tool = String(e.tool ?? "?");
				stats.toolsByName[tool] = (stats.toolsByName[tool] ?? 0) + 1;
				pending.push({ tool, args: (e.args ?? {}) as Record<string, unknown>, ...(typeof e.content === "string" ? { content: e.content } : {}) });
			} else if (e.type === "tool_result") {
				const tool = String(e.tool ?? "?");
				const at = pending.findIndex(p => p.tool === tool);
				const call = at >= 0 ? pending.splice(at, 1)[0] : undefined;
				const ok = e.ok !== false;
				if (tool === "invalid_call") stats.invalidCalls++;
				else if (!ok) { stats.failedCalls++; if (/^Refused/.test(String(e.text ?? ""))) stats.deniedCalls++; }
				if (!isEditTool(tool)) continue;
				const text = String(e.text ?? "");
				const p = String(call?.args.path ?? "").replace(/\\/g, "/");
				const method = typeof e.editMethod === "string" ? e.editMethod : tool;
				const record: EditRecord = { tool, method, path: p, outcome: ok ? "accepted" : /^Refused/.test(text) ? "refused" : "failed", added: null, removed: null, changed: null };
				if (ok && call && p) {
					const before = state[p] === undefined ? undefined : toLines(state[p]!);
					let after: string[] | undefined;
					if (tool === "write_file" && call.content !== undefined) after = toLines(call.content);
					else if (tool === "replace_lines" && before) {
						const from = Number(call.args.from), to = Number(call.args.to);
						if (Number.isInteger(from) && Number.isInteger(to) && from >= 1 && from <= to && to <= before.length) {
							const body = call.content ?? "";
							after = [...before.slice(0, from - 1), ...toLines(body), ...before.slice(to)];
						}
					}
					if (after) {
						if (before) { const d = diffLines(before, after); record.added = d.added; record.removed = d.removed; record.changed = changedLines(d); }
						else { record.added = after.length; record.removed = 0; record.changed = after.length; } // a new file
						state[p] = after.join("\n") + (after.length ? "\n" : "");
					}
				}
				stats.edits.push(record);
			}
		}
	}
	return stats;
}

// ---------------------------------------------------------------- trial

export interface Trial {
	arm: string; task: string; repeat: number; dir: string;
	/** True when there is no result.json or the trial was lost to infrastructure. Excluded from denominators. */
	invalid: boolean; infraNote?: string;
	verdict: string; pass: boolean; publicPass: boolean | null;
	/** Public pass but the independent judge failed. */
	publicPassJudgeFail: boolean;
	firstAttempt: boolean; recovered: boolean;
	requests: number | null; tokens: number | null; seconds: number | null;
	traceKnown: boolean;
	toolCalls: number | null; toolsByName: Record<string, number>; invalidCalls: number | null;
	edits: EditRecord[];
	policyFields: Record<string, unknown>;
	/** Final file vs fixture. Null when the final file or the fixture is unavailable. */
	finalDiff: { added: number; removed: number; changed: number } | null;
	unrelated: { related: number; unrelated: number } | null;
	unrelatedNote?: string;
	/** Replay of the trace's accepted edits equals the delivered file; null when not checkable. */
	replayMatchesFinal: boolean | null;
}

export interface TrialLocation { arm: string; task: string; repeat: number; dir: string }
export interface TrialSources {
	/** Fixture root containing the task's files, e.g. examples/eval/fixtures/rtl-debug. */
	fixtureRoot: string;
	/** Tasks root containing <task>/task.json and <task>/check/reference/edits.json. */
	tasksRoot: string;
}

const FAIL_INFRA = /ECONNREFUSED|ECONNRESET|fetch failed|ENOENT|EADDRINUSE|socket hang up/i;
const readJson = (p: string): any => { try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return undefined; } };

export function loadTrial(loc: TrialLocation, src: TrialSources): Trial {
	const base = { arm: loc.arm, task: loc.task, repeat: loc.repeat, dir: loc.dir };
	const empty: Trial = { ...base, invalid: true, verdict: "MISSING", pass: false, publicPass: null, publicPassJudgeFail: false, firstAttempt: false, recovered: false, requests: null, tokens: null, seconds: null, traceKnown: false, toolCalls: null, toolsByName: {}, invalidCalls: null, edits: [], policyFields: {}, finalDiff: null, unrelated: null, replayMatchesFinal: null };
	const result = readJson(path.join(loc.dir, "result.json"));
	if (!result) return { ...empty, infraNote: "no result.json (evaluator did not finish)" };
	const record = readJson(path.join(loc.dir, "run-record.json"));
	const wf = readJson(path.join(loc.dir, "workflow-state.json"));
	const taskJson = readJson(path.join(src.tasksRoot, loc.task, "task.json"));
	const files: string[] = Array.isArray(taskJson?.files) ? taskJson.files : [];

	const fixtures: Record<string, string> = {};
	for (const f of files) { const p = path.join(src.fixtureRoot, f); if (fs.existsSync(p)) fixtures[f] = fs.readFileSync(p, "utf8"); }

	const tfiles = traceFiles(loc.dir);
	const stats = tfiles.length ? analyseTraces(tfiles.map(readTrace), fixtures) : undefined;

	const pass = (result.pass ?? result.verdict === "PASS") === true && result.status !== "invalid";
	const checks = wf?.factory?.checks as { passed: boolean }[] | undefined;
	const firstAttempt = pass && checks?.length === 1 && checks[0]!.passed === true;
	const noResponses = stats ? stats.requests > 0 && stats.responses === 0 : (result.tokens === 0 && result.modelCalls > 0);
	const infraLine = FAIL_INFRA.test(String(result.text ?? "")) ? String(result.text).split("\n").find(l => FAIL_INFRA.test(l)) : undefined;
	const invalid = !!infraLine || (!pass && noResponses) || result.status === "invalid" || record?.verdict?.status === "invalid";
	const publicRaw = result.publicVerified ?? record?.verdict?.publicVerified;
	const publicPass = typeof publicRaw === "boolean" ? publicRaw : null;

	// Delivered file versus fixture, plus overlap with the reference edit locations.
	let finalDiff: Trial["finalDiff"] = null, unrelated: Trial["unrelated"] = null, unrelatedNote: string | undefined, replayMatchesFinal: boolean | null = null;
	const file = files[0];
	const finalPath = file ? path.join(loc.dir, "work", file) : "";
	if (file && fixtures[file] !== undefined && fs.existsSync(finalPath)) {
		const finalText = fs.readFileSync(finalPath, "utf8");
		const d = diffLines(toLines(fixtures[file]!), toLines(finalText));
		finalDiff = { added: d.added, removed: d.removed, changed: changedLines(d) };
		const refPath = path.join(src.tasksRoot, loc.task, "check", "reference", "edits.json");
		const ref = fs.existsSync(refPath) ? referenceRanges(fixtures[file]!, readJson(refPath)) : { ranges: [], located: false, reason: "no reference edits for this task" };
		unrelated = relatedSplit(d, ref);
		if (!unrelated) unrelatedNote = ref.reason;
		if (stats && stats.edits.some(e => e.outcome === "accepted")) replayMatchesFinal = diffLines(toLines(stats.replayed[file] ?? ""), toLines(finalText)).hunks.length === 0;
	} else unrelatedNote = "delivered or fixture file missing";

	return {
		...base, invalid, ...(invalid ? { infraNote: infraLine ?? (noResponses ? "model server returned no response" : "R2 status invalid") } : {}),
		verdict: String(result.verdict ?? ""), pass, publicPass,
		publicPassJudgeFail: !pass && (publicPass === true || record?.verdict?.falseClaim === true),
		firstAttempt, recovered: pass && !firstAttempt,
		requests: stats ? stats.requests : typeof result.modelCalls === "number" ? result.modelCalls : null,
		tokens: stats ? stats.outputTokens : typeof result.tokens === "number" ? result.tokens : null,
		seconds: typeof result.seconds === "number" ? result.seconds : null,
		traceKnown: !!stats,
		toolCalls: stats ? stats.toolCalls : null, toolsByName: stats?.toolsByName ?? {}, invalidCalls: stats ? stats.invalidCalls : null,
		edits: stats?.edits ?? [], policyFields: stats?.policyFields ?? {},
		finalDiff, unrelated, ...(unrelatedNote ? { unrelatedNote } : {}), replayMatchesFinal,
	};
}

// ---------------------------------------------------------------- discovery

/** Paired driver layout: <out>/<arm>-r<repeat>/<task>/<project>/<task>. */
export function discoverE1(out: string, arms: readonly string[], projects: Readonly<Record<string, string>> = {}): TrialLocation[] {
	const locs: TrialLocation[] = [];
	for (const arm of arms) for (const name of fs.existsSync(out) ? fs.readdirSync(out) : []) {
		const m = new RegExp(`^${arm.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}-r(\\d+)$`).exec(name);
		if (!m || !fs.statSync(path.join(out, name)).isDirectory()) continue;
		for (const task of fs.readdirSync(path.join(out, name))) {
			const dir = path.join(out, name, task, projects[arm] ?? "rtl-debug", task);
			if (fs.existsSync(path.join(out, name, task, "DONE"))) locs.push({ arm, task, repeat: Number(m[1]), dir });
		}
	}
	return locs;
}

/** R6.2 layout: <dir>/<arm>-r<repeat>/rtl-debug/<task>, with a DONE marker per arm-repeat. */
export function discoverR6(root: string, arms: readonly string[], repeats: number): TrialLocation[] {
	const locs: TrialLocation[] = [];
	for (const arm of arms) for (let repeat = 1; repeat <= repeats; repeat++) {
		const dir = path.join(root, `${arm}-r${repeat}`);
		if (!fs.existsSync(path.join(dir, "DONE"))) continue;
		const base = path.join(dir, "rtl-debug");
		for (const task of fs.existsSync(base) ? fs.readdirSync(base) : []) locs.push({ arm, task, repeat, dir: path.join(base, task) });
	}
	return locs;
}

// ---------------------------------------------------------------- aggregation

export interface ArmStats {
	arm: string; scheduled: number; valid: number; invalid: number;
	solved: number; firstAttempt: number; recovered: number; majorityTasks: number; tasks: number;
	publicPassJudgeFail: number;
	toolCalls: number | null; toolsByName: Record<string, number>; invalidCalls: number | null;
	edits: { total: number; accepted: number; refused: number; failed: number; writeFile: number; replaceLines: number; writeFileNarrow: number; writeFileKnown: number };
	requests: number | null; tokens: number | null; seconds: number | null;
	perSolve: { requests: number | null; tokens: number | null; seconds: number | null };
	/** Trials without a trace: their tool and edit numbers are unknown, not zero. */
	traceMissing: number;
	finalChanged: { n: number; mean: number | null; median: number | null; max: number | null };
	unrelatedLines: { n: number; total: number | null; trialsWithUnrelated: number };
	writeFileChanged: Record<string, number>;
}

const sum = (xs: (number | null)[]): number | null => xs.some(x => x === null) ? null : (xs as number[]).reduce((a, b) => a + b, 0);
const median = (xs: number[]): number | null => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); const m = Math.floor(s.length / 2); return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2; };
export const NARROW_WRITE_LINES = 3;
const bucket = (n: number) => n === 0 ? "0" : n <= 3 ? "1-3" : n <= 10 ? "4-10" : n <= 30 ? "11-30" : ">30";
export const BUCKETS = ["0", "1-3", "4-10", "11-30", ">30"] as const;

export function armStats(arm: string, trials: readonly Trial[]): ArmStats {
	const mine = trials.filter(t => t.arm === arm);
	const valid = mine.filter(t => !t.invalid);
	const solved = valid.filter(t => t.pass);
	const traced = valid.filter(t => t.traceKnown);
	const tasks = [...new Set(valid.map(t => t.task))];
	const byName: Record<string, number> = {};
	for (const t of traced) for (const [k, v] of Object.entries(t.toolsByName)) byName[k] = (byName[k] ?? 0) + v;
	const edits = traced.flatMap(t => t.edits);
	const wf = edits.filter(e => e.tool === "write_file" && e.outcome === "accepted");
	const writeFileChanged: Record<string, number> = Object.fromEntries(BUCKETS.map(b => [b, 0]));
	for (const e of wf) if (e.changed !== null) writeFileChanged[bucket(e.changed)]!++;
	const traceUnknown = traced.length !== valid.length;
	const requests = sum(valid.map(t => t.requests)), tokens = sum(valid.map(t => t.tokens)), seconds = sum(valid.map(t => t.seconds));
	const per = (v: number | null) => v !== null && solved.length ? v / solved.length : null;
	const finals = valid.filter(t => t.finalDiff).map(t => t.finalDiff!.changed);
	const unrel = valid.filter(t => t.unrelated);
	return {
		arm, scheduled: mine.length, valid: valid.length, invalid: mine.length - valid.length,
		solved: solved.length, firstAttempt: valid.filter(t => t.firstAttempt).length, recovered: valid.filter(t => t.recovered).length,
		majorityTasks: tasks.filter(k => valid.filter(t => t.task === k && t.pass).length * 2 > valid.filter(t => t.task === k).length).length, tasks: tasks.length,
		publicPassJudgeFail: valid.filter(t => t.publicPassJudgeFail).length,
		toolCalls: traceUnknown ? null : sum(valid.map(t => t.toolCalls)), toolsByName: byName, invalidCalls: traceUnknown ? null : sum(valid.map(t => t.invalidCalls)),
		edits: {
			total: edits.length, accepted: edits.filter(e => e.outcome === "accepted").length, refused: edits.filter(e => e.outcome === "refused").length, failed: edits.filter(e => e.outcome === "failed").length,
			writeFile: edits.filter(e => e.tool === "write_file").length, replaceLines: edits.filter(e => e.tool === "replace_lines").length,
			writeFileNarrow: wf.filter(e => e.changed !== null && e.changed <= NARROW_WRITE_LINES).length, writeFileKnown: wf.filter(e => e.changed !== null).length,
		},
		requests, tokens, seconds,
		perSolve: { requests: per(requests), tokens: per(tokens), seconds: per(seconds) },
		traceMissing: valid.length - traced.length,
		finalChanged: { n: finals.length, mean: finals.length ? finals.reduce((a, b) => a + b, 0) / finals.length : null, median: median(finals), max: finals.length ? Math.max(...finals) : null },
		unrelatedLines: { n: unrel.length, total: unrel.length ? unrel.reduce((s, t) => s + t.unrelated!.unrelated, 0) : null, trialsWithUnrelated: unrel.filter(t => t.unrelated!.unrelated > 0).length },
		writeFileChanged,
	};
}

export interface PairedTrials { both: number; gained: number; lost: number; bothPass: number; bothFail: number; signTestP: number | null; gainedKeys: string[]; lostKeys: string[] }

/** Pair by task and repeat; only pairs where both trials are valid count. */
export function pairTrials(trials: readonly Trial[], control: string, candidate: string): PairedTrials {
	const key = (t: Trial) => `${t.task}#${t.repeat}`;
	const c = new Map(trials.filter(t => t.arm === control && !t.invalid).map(t => [key(t), t]));
	const out: PairedTrials = { both: 0, gained: 0, lost: 0, bothPass: 0, bothFail: 0, signTestP: null, gainedKeys: [], lostKeys: [] };
	for (const t of trials.filter(t => t.arm === candidate && !t.invalid)) {
		const o = c.get(key(t)); if (!o) continue;
		out.both++;
		if (t.pass && !o.pass) { out.gained++; out.gainedKeys.push(key(t)); }
		else if (!t.pass && o.pass) { out.lost++; out.lostKeys.push(key(t)); }
		else if (t.pass) out.bothPass++; else out.bothFail++;
	}
	out.signTestP = exactSignTestP(out.gained, out.lost);
	return out;
}

export function toRow(t: Trial): TrialRow {
	return { runId: `${t.arm}-r${t.repeat}-${t.task}`, arm: t.arm, task: t.task, trial: t.repeat, verified: t.pass, firstAttempt: t.firstAttempt, requests: t.requests, seconds: t.seconds, tokens: t.tokens, ...(t.invalid ? { invalid: true } : {}) };
}

// ---------------------------------------------------------------- rendering

const NA = "N/A";
const pct = (n: number, d: number) => d ? `${n}/${d} (${(100 * n / d).toFixed(0)}%)` : NA;
const num = (v: number | null, digits = 0) => v === null ? "unknown" : v.toFixed(digits);
const ratio = (n: number | null, d: number | null) => n === null || d === null || d === 0 ? NA : (100 * n / d).toFixed(1) + "%";
const f1 = (v: number | null) => v === null ? NA : v.toFixed(1);

export interface Report { trials: Trial[]; stats: ArmStats[]; paired: ReturnType<typeof comparePaired> | null; pairedTrials: PairedTrials | null; tables: string; report: string }

export function buildReport(trials: readonly Trial[], arms: readonly string[], opts: { title?: string; control?: string; candidate?: string } = {}): Report {
	const stats = arms.map(a => armStats(a, trials));
	const control = opts.control ?? arms[0], candidate = opts.candidate ?? arms[1];
	const paired = control && candidate && arms.includes(control) && arms.includes(candidate) ? comparePaired(trials.map(toRow), control, candidate) : null;
	const pt = control && candidate && paired ? pairTrials(trials, control, candidate) : null;
	const L: string[] = [];

	L.push("## Outcomes", "", "| Arm | Independent solves / valid | First-attempt | Recovered after initial failure | Majority-solved tasks | Public pass, judge fail | Invalid trials |", "|---|---|---|---|---|---|---|");
	for (const s of stats) L.push(`| ${s.arm} | ${pct(s.solved, s.valid)} | ${pct(s.firstAttempt, s.valid)} | ${pct(s.recovered, s.valid)} | ${s.majorityTasks}/${s.tasks || 0} | ${s.publicPassJudgeFail} | ${s.invalid} |`);

	if (paired && pt && control && candidate) {
		L.push("", `## Paired ${control} -> ${candidate}`, "", "| Level | both pass | gained | lost | both fail | sign-test p |", "|---|---|---|---|---|---|");
		L.push(`| per task and repeat (n=${pt.both}) | ${pt.bothPass} | ${pt.gained} | ${pt.lost} | ${pt.bothFail} | ${pt.signTestP === null ? NA : pt.signTestP.toFixed(3)} |`);
		L.push(`| per task, majority (n=${paired.tasks.length}) | ${paired.counts.bothPass} | ${paired.counts.gained} | ${paired.counts.lost} | ${paired.counts.bothFail} | ${paired.signTestP === null ? NA : paired.signTestP.toFixed(3)} |`);
		L.push("", `Gained (task#repeat): ${pt.gainedKeys.join(", ") || "none"}`, `Lost (task#repeat): ${pt.lostKeys.join(", ") || "none"}`);
		const maj = (cat: string) => paired.tasks.filter(t => t.category === cat).map(t => t.task).join(", ") || "none";
		L.push(`Majority gained: ${maj("gained")}`, `Majority lost: ${maj("lost")}`, `Excluded tasks (no valid trial in one arm): ${paired.excludedTasks.join(", ") || "none"}`);
	}

	L.push("", "## Cost", "", "| Arm | Requests | Output tokens | Wall seconds | Requests / solve | Tokens / solve | Seconds / solve |", "|---|---|---|---|---|---|---|");
	for (const s of stats) L.push(`| ${s.arm} | ${num(s.requests)} | ${num(s.tokens)} | ${num(s.seconds)} | ${f1(s.perSolve.requests)} | ${f1(s.perSolve.tokens)} | ${f1(s.perSolve.seconds)} |`);

	L.push("", "## Tool use (from traces; trials without a trace are unknown, not zero)", "", "| Arm | Trials without trace | Tool calls | By tool | Invalid calls | Invalid / calls |", "|---|---|---|---|---|---|");
	for (const s of stats) L.push(`| ${s.arm} | ${s.traceMissing} | ${num(s.toolCalls)} | ${Object.entries(s.toolsByName).sort().map(([k, v]) => `${k}: ${v}`).join(", ") || (s.traceMissing ? "unknown" : "none")} | ${num(s.invalidCalls)} | ${ratio(s.invalidCalls, s.toolCalls)} |`);

	L.push("", "## Edits: did the policy change behaviour?", "", "| Arm | Edit calls | Accepted | Refused | Failed | write_file | replace_lines | replace_lines share | write_file with <=3 changed lines |", "|---|---|---|---|---|---|---|---|---|");
	for (const s of stats) { const e = s.edits; L.push(`| ${s.arm} | ${e.total} | ${e.accepted} | ${e.refused} | ${e.failed} | ${e.writeFile} | ${e.replaceLines} | ${ratio(e.replaceLines, e.total)} | ${e.writeFileKnown ? `${e.writeFileNarrow}/${e.writeFileKnown} (accepted writes)` : NA} |`); }
	L.push("", "Changed lines per accepted write_file edit (max of added and removed against the previous known text):", "", "| Arm | " + BUCKETS.join(" | ") + " |", "|---|" + BUCKETS.map(() => "---|").join(""));
	for (const s of stats) L.push(`| ${s.arm} | ` + BUCKETS.map(b => s.writeFileChanged[b]).join(" | ") + " |");

	L.push("", "## Edit scope (final delivered file against the original fixture)", "", "| Arm | trials measured | mean changed lines | median | max | unrelated lines changed (total) | trials with unrelated changes |", "|---|---|---|---|---|---|---|");
	for (const s of stats) L.push(`| ${s.arm} | ${s.finalChanged.n} | ${f1(s.finalChanged.mean)} | ${s.finalChanged.median ?? NA} | ${s.finalChanged.max ?? NA} | ${s.unrelatedLines.total ?? NA} (n=${s.unrelatedLines.n}) | ${s.unrelatedLines.n ? `${s.unrelatedLines.trialsWithUnrelated}/${s.unrelatedLines.n}` : NA} |`);
	L.push("", "Changed lines = max(added, removed) per diff hunk, summed. Unrelated = hunks that do not overlap the lines the private reference fix touches (offline measure; a hunk is wholly related or wholly unrelated). Replay check (trace edits replayed from the fixture equal the delivered file): " + (() => { const t = trials.filter(x => !x.invalid && x.replayMatchesFinal !== null); return t.length ? `${t.filter(x => x.replayMatchesFinal).length}/${t.length}` : NA; })() + ".");

	L.push("", "## Per task passes (valid trials)", "", "| Task | " + arms.join(" | ") + " |", "|---|" + arms.map(() => "---|").join(""));
	for (const task of [...new Set(trials.map(t => t.task))].sort()) L.push(`| ${task} | ` + arms.map(a => { const v = trials.filter(t => t.arm === a && t.task === task && !t.invalid); return v.length ? `${v.filter(t => t.pass).length}/${v.length}` : "-"; }).join(" | ") + " |");

	const inv = trials.filter(t => t.invalid);
	L.push("", "Invalid (excluded) trials: " + (inv.map(t => `${t.arm}-r${t.repeat}/${t.task}: ${t.infraNote}`).join("; ") || "none"));

	const tables = L.join("\n") + "\n";
	const head = [`# ${opts.title ?? "Edit policy report"}`, "", `Arms: ${arms.join(", ")}. Trials: ${trials.length}. All budgeted failures are included; invalid trials are listed, not hidden.`, ""];
	const lines = ["", "## Per trial", "", "| arm | rep | task | pass | first | requests | tokens | s | tool calls | edits (w/r/refused) | final changed | unrelated |", "|---|---|---|---|---|---|---|---|---|---|---|---|"];
	for (const t of trials) lines.push(`| ${t.arm} | ${t.repeat} | ${t.task} | ${t.invalid ? "INVALID" : t.pass ? "PASS" : "FAIL"} | ${t.firstAttempt ? "yes" : "no"} | ${num(t.requests)} | ${num(t.tokens)} | ${t.seconds === null ? "unknown" : t.seconds.toFixed(0)} | ${num(t.toolCalls)} | ${t.traceKnown ? `${t.edits.filter(e => e.tool === "write_file").length}/${t.edits.filter(e => e.tool === "replace_lines").length}/${t.edits.filter(e => e.outcome !== "accepted").length}` : "unknown"} | ${t.finalDiff?.changed ?? NA} | ${t.unrelated?.unrelated ?? NA} |`);
	return { trials: [...trials], stats, paired, pairedTrials: pt, tables, report: head.join("\n") + tables + lines.join("\n") + "\n" };
}

export function writeReport(outDir: string, r: Report): void {
	fs.mkdirSync(outDir, { recursive: true });
	fs.writeFileSync(path.join(outDir, "report.md"), r.report);
	fs.writeFileSync(path.join(outDir, "tables.md"), r.tables);
	fs.writeFileSync(path.join(outDir, "trials.json"), JSON.stringify({ trials: r.trials, stats: r.stats, paired: r.paired, pairedTrials: r.pairedTrials }, null, "\t") + "\n");
}
