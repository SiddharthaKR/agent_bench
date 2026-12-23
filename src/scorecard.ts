/**
 * Daily H0: a read-only scorecard of recorded session events (the JSONL a live run writes, one event per line).
 * Pure functions over parsed events; no model, no workspace access. Independent grades come from outside the trace.
 */

export interface TraceEvent {
	type: string;
	ms?: number;
	[key: string]: unknown;
}

/** Why a tool call failed, from its status and result text. Blocked and denied stay apart from tool errors. */
export type FailureCategory =
	| "edit-format"
	| "edit-no-match"
	| "edit-ambiguous"
	| "stale-target"
	| "cut-off-call"
	| "unreadable-call"
	| "search-empty"
	| "missing-path"
	| "compile"
	| "simulation"
	| "missing-tool"
	| "wrong-input"
	| "tool-misuse"
	| "write-refused"
	| "command-exit"
	| "budget"
	| "loop-guard"
	| "refused"
	| "denied"
	| "other";

export interface ScoredCall {
	id: string;
	tool: string;
	status: string;
	target: string;
	category?: FailureCategory;
	/** Same tool and arguments as an earlier call, with no file change in between, and no new result. */
	repeat: boolean;
}

export interface TraceScore {
	label: string;
	locale: "en" | "ja";
	elapsedMs: number;
	modelCalls: number;
	peakContext: number;
	promptTokens: number;
	outputTokens: number;
	calls: ScoredCall[];
	byTool: Record<string, { ok: number; failed: number; blocked: number; denied: number }>;
	categories: Partial<Record<FailureCategory, number>>;
	repeats: number;
	/** Successful search_code calls that found nothing: not tool errors, but no evidence either. */
	emptySearches: number;
	changedFiles: string[];
	verification: string;
	firstFailure?: string;
	answer: string;
}

const CATEGORY_RULES: [FailureCategory, RegExp][] = [
	["budget", /limit of \d+ tool calls was reached/i],
	["loop-guard", /blocked \d+ times for repeating|same \S+ call as your last one|exact call \d+ times/i],
	["cut-off-call", /cut off by the reply length limit/i],
	["edit-format", /needs the text to find, then a line =+|=======/],
	["edit-no-match", /was not found in .*even ignoring whitespace|old_text was not found/i],
	["edit-ambiguous", /old_text matches \d+ places/i],
	["stale-target", /may no longer be the lines you meant|changed since you read/i],
	["search-empty", /^No matches|no matches for/i],
	["missing-path", /does not exist|not found\b|No such file|ENOENT|\bis missing\b|No reports found/i],
	["wrong-input", /is not a \.v, \.sv/i],
	["write-refused", /^Nothing was written/i],
	["tool-misuse", /already exists; edit|has no CHECKS BEGIN|Unknown skill|Give only statements|past the end/i],
	["missing-tool", /not on PATH|is not recognized|command not found|not installed/i],
	["compile", /syntax error|compile (failed|error)|error: |errors are in the (testbench|design)/i],
	["command-exit", /^Exit code: [1-9]/],
	["simulation", /FAIL|mismatch|\$fatal/],
];

/** A failure's category from its status and result. Exported for tests and replay. */
export function categorize(status: string, tool: string, result: string): FailureCategory | undefined {
	if (status === "ok" || status === "running" || status === "waiting") return undefined;
	if (status === "rejected") return "denied";
	if (tool === "unreadable call") return /cut off/i.test(result) ? "cut-off-call" : "unreadable-call";
	for (const [category, rule] of CATEGORY_RULES) if (rule.test(result)) return category;
	return status === "blocked" || /^(Refused|Not applied|Not written|Stopped)/i.test(result) ? "refused" : "other";
}

export type SearchOutcome = "hits" | "fallback-hits" | "widened-hint" | "empty" | "error" | "unknown";

/** What a search_code result gave: hit lines, hits only after dropping quotes (either message layout), none, or an error. */
export function searchOutcome(status: string, result: string): { outcome: SearchOutcome; hits: number } {
	if (status !== "ok") return { outcome: "error", hits: 0 };
	const hits = result.split("\n").filter((line) => /^[^\s:][^:\n]*:\d+: /.test(line)).length;
	const fallback = /without the surrounding quotes/.test(result);
	if (hits > 0) return { outcome: fallback ? "fallback-hits" : "hits", hits };
	if (/^No matches for /.test(result)) return { outcome: /nearest enclosing folder with matches/.test(result) ? "widened-hint" : "empty", hits: 0 };
	return { outcome: "unknown", hits: 0 };
}

/** Final step records only: a step is logged as running/waiting, then again with its outcome under the same id. */
export function finalSteps(events: readonly TraceEvent[]): TraceEvent[] {
	const byId = new Map<string, TraceEvent>();
	for (const e of events) {
		if (e.type !== "step" || e.status === "running" || e.status === "waiting") continue;
		byId.set(String(e.id), e);
	}
	return [...byId.values()];
}

export function scoreTrace(label: string, events: readonly TraceEvent[]): TraceScore {
	const usage = events.filter((e) => e.type === "usage");
	const user = events.find((e) => e.type === "user");
	const locale = /[\u3040-\u30ff\u4e00-\u9faf]/.test(String(user?.text ?? "")) ? "ja" : "en";
	const steps = finalSteps(events);
	// Ordered timeline of final steps and file changes, so a repeat only counts when nothing changed in between.
	const order = new Map(events.map((e, i) => [e, i]));
	const fileTimes = events.flatMap((e, i) => e.type === "file" ? [i] : []);
	const seen = new Map<string, { index: number; result: string }>();
	const calls: ScoredCall[] = [];
	const byTool: TraceScore["byTool"] = {};
	const categories: TraceScore["categories"] = {};
	let firstFailure: string | undefined;
	let emptySearches = 0;
	for (const step of steps.sort((a, b) => order.get(a)! - order.get(b)!)) {
		const index = order.get(step)!;
		const tool = String(step.tool ?? "");
		const status = String(step.status ?? "");
		const result = String(step.result ?? "");
		const key = `${tool}\u0000${String(step.call ?? "").replace(/\s+/g, " ").trim()}`;
		const prior = seen.get(key);
		const changedBetween = prior !== undefined && fileTimes.some((t) => t > prior.index && t < index);
		const repeat = prior !== undefined && !changedBetween && (status !== "ok" || prior.result === result);
		seen.set(key, { index, result });
		const category = categorize(status, tool, result);
		if (tool === "search_code" && searchOutcome(status, result).outcome === "empty") {
			emptySearches++;
			firstFailure ??= "search_code:search-empty";
		}
		const row = (byTool[tool] ??= { ok: 0, failed: 0, blocked: 0, denied: 0 });
		if (status === "ok") row.ok++;
		else if (status === "rejected") row.denied++;
		else if (status === "blocked") row.blocked++;
		else row.failed++;
		if (category) {
			categories[category] = (categories[category] ?? 0) + 1;
			firstFailure ??= `${tool}:${category}`;
		}
		calls.push({ id: String(step.id), tool, status, target: String(step.target ?? ""), ...(category ? { category } : {}), repeat });
	}
	const walk = events.filter((e) => e.type === "walkthrough").pop() as { verification?: string } | undefined;
	const answer = String(events.filter((e) => e.type === "agent").pop()?.text ?? "");
	return {
		label,
		locale,
		elapsedMs: Number(events.at(-1)?.ms ?? 0),
		modelCalls: Math.max(0, ...usage.map((u) => Number(u.modelCalls ?? 0))),
		peakContext: Math.max(0, ...usage.map((u) => Number(u.contextTokens ?? 0))),
		promptTokens: usage.reduce((sum, u) => sum + Number(u.contextTokens ?? 0), 0),
		outputTokens: Math.max(0, ...usage.map((u) => Number(u.outputTokens ?? 0))),
		calls,
		byTool,
		categories,
		repeats: calls.filter((c) => c.repeat).length,
		emptySearches,
		changedFiles: [...new Set(events.filter((e) => e.type === "file").map((e) => String(e.path)))],
		verification: walk?.verification ?? "none",
		...(firstFailure ? { firstFailure } : {}),
		answer,
	};
}

/** Independent outcome of one run, recorded outside the trace by the task's own check. */
export interface Grade {
	pass: boolean;
	/** The answer claimed work or a result that the evidence does not support. */
	unsupportedClaim?: boolean;
}

export interface Aggregate {
	runs: number;
	passes: number;
	calls: number;
	failedCalls: number;
	blocked: number;
	denied: number;
	repeats: number;
	repeatRate: number;
	emptySearches: number;
	withInitialFailure: number;
	recovered: number;
	unsupportedClaims: number;
	elapsedMs: number;
	msPerPass: number | null;
	promptTokens: number;
	outputTokens: number;
	peakContext: number;
	byTool: TraceScore["byTool"];
	categories: TraceScore["categories"];
}

export function aggregate(scores: readonly TraceScore[], grades: Readonly<Record<string, Grade>>): Aggregate {
	const byTool: TraceScore["byTool"] = {};
	const categories: TraceScore["categories"] = {};
	for (const s of scores) {
		for (const [tool, row] of Object.entries(s.byTool)) {
			const sum = (byTool[tool] ??= { ok: 0, failed: 0, blocked: 0, denied: 0 });
			sum.ok += row.ok; sum.failed += row.failed; sum.blocked += row.blocked; sum.denied += row.denied;
		}
		for (const [k, n] of Object.entries(s.categories)) categories[k as FailureCategory] = (categories[k as FailureCategory] ?? 0) + (n ?? 0);
	}
	const passes = scores.filter((s) => grades[s.label]?.pass).length;
	const calls = scores.reduce((n, s) => n + s.calls.length, 0);
	const repeats = scores.reduce((n, s) => n + s.repeats, 0);
	const initial = scores.filter((s) => s.firstFailure);
	const elapsedMs = scores.reduce((n, s) => n + s.elapsedMs, 0);
	return {
		runs: scores.length,
		passes,
		calls,
		failedCalls: scores.reduce((n, s) => n + s.calls.filter((c) => c.status !== "ok" && c.status !== "blocked" && c.status !== "rejected").length, 0),
		blocked: scores.reduce((n, s) => n + s.calls.filter((c) => c.status === "blocked").length, 0),
		denied: scores.reduce((n, s) => n + s.calls.filter((c) => c.status === "rejected").length, 0),
		repeats,
		repeatRate: calls ? repeats / calls : 0,
		emptySearches: scores.reduce((n, s) => n + s.emptySearches, 0),
		withInitialFailure: initial.length,
		recovered: initial.filter((s) => grades[s.label]?.pass).length,
		unsupportedClaims: scores.filter((s) => grades[s.label]?.unsupportedClaim).length,
		elapsedMs,
		msPerPass: passes ? elapsedMs / passes : null,
		promptTokens: scores.reduce((n, s) => n + s.promptTokens, 0),
		outputTokens: scores.reduce((n, s) => n + s.outputTokens, 0),
		peakContext: Math.max(0, ...scores.map((s) => s.peakContext)),
		byTool,
		categories,
	};
}

export function parseJsonl(text: string): TraceEvent[] {
	return text.split(/\r?\n/).filter((line) => line.trim()).map((line) => JSON.parse(line) as TraceEvent);
}

/**
 * Review 2026-12-22 (chain-8 s2, C: full): a trace file cut off mid-write. The parsable events, and a problem when a line
 * does not parse or the file does not end with a newline (the last event may be missing).
 */
export function readTrace(text: string): { events: TraceEvent[]; problem?: string } {
	const lines = text.split(/\r?\n/).filter((line) => line.trim());
	const events: TraceEvent[] = [];
	let bad = 0;
	for (const line of lines) {
		try { events.push(JSON.parse(line) as TraceEvent); } catch { bad++; }
	}
	const problem = bad ? `${bad} unparsable trace line(s)` : lines.length && !/\n\s*$/.test(text) ? "trace does not end with a newline" : undefined;
	return problem ? { events, problem } : { events };
}

export interface RoundTask { id: string; outcome: "ran" | "timeout" | "infrastructure" | "missing"; exit?: number; wallS?: number }

/**
 * Codex CR-08: whether one label's round may be scored. Every task needs exactly one runner exit record; exit 0 needs a
 * trace that went idle (the agent finished), exit 2 is the runner's 600 s timeout and stays a solver failure, any other
 * exit or an unusable trace is infrastructure. The meta must name the expected revision, approval policy and model.
 */
export function roundCompleteness(input: {
	meta: string; done: boolean; taskIds: readonly string[];
	traces: Readonly<Record<string, readonly TraceEvent[] | undefined>>;
	expected: { revision: string; approveAll: string; modelDigest: string };
	/** readTrace problems per task (a truncated or corrupt trace file). */
	traceProblems?: Readonly<Record<string, string | undefined>>;
	/** Per task, grading artifacts the runner should have left and did not (workspace, changed list). */
	missingArtifacts?: Readonly<Record<string, readonly string[] | undefined>>;
}): { complete: boolean; problems: string[]; tasks: RoundTask[] } {
	const problems: string[] = [];
	if (!input.done) problems.push("no DONE file");
	const head = /\brev=(\S+)\s+approve_all=(\S+)/.exec(input.meta);
	if (!head) problems.push("meta has no rev=/approve_all= line");
	else {
		if (!head[1]!.startsWith(input.expected.revision) && !input.expected.revision.startsWith(head[1]!)) problems.push(`revision is ${head[1]}, expected ${input.expected.revision}`);
		if (head[2] !== input.expected.approveAll) problems.push(`approve_all is ${head[2]}, expected ${input.expected.approveAll}`);
	}
	if (!input.meta.includes(input.expected.modelDigest)) problems.push(`model digest ${input.expected.modelDigest} not in meta`);
	const tasks = input.taskIds.map((id): RoundTask => {
		const records = [...input.meta.matchAll(new RegExp(`^${id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} exit=(\\d+) wall=(\\d+)s$`, "gm"))];
		if (records.length === 0) { problems.push(`${id}: no exit record`); return { id, outcome: "missing" }; }
		if (records.length > 1) { problems.push(`${id}: ${records.length} exit records`); return { id, outcome: "infrastructure" }; }
		const exit = Number(records[0]![1]), wallS = Number(records[0]![2]);
		if (exit === 2) return { id, outcome: "timeout", exit, wallS };
		if (exit !== 0) { problems.push(`${id}: runner exit ${exit} (infrastructure)`); return { id, outcome: "infrastructure", exit, wallS }; }
		const events = input.traces[id] ?? [];
		// The agent finished only if its last status is idle: an idle earlier in the run says nothing about the end.
		const idle = (events.filter((e) => e.type === "status").at(-1) as { state?: string } | undefined)?.state === "idle";
		if (!events.length || !idle) { problems.push(`${id}: exit 0 but the trace is empty or did not end idle (infrastructure)`); return { id, outcome: "infrastructure", exit, wallS }; }
		const broken = input.traceProblems?.[id];
		if (broken) { problems.push(`${id}: exit 0 but ${broken} (infrastructure)`); return { id, outcome: "infrastructure", exit, wallS }; }
		const missing = input.missingArtifacts?.[id] ?? [];
		if (missing.length) { problems.push(`${id}: exit 0 but ${missing.join(", ")} missing (infrastructure)`); return { id, outcome: "infrastructure", exit, wallS }; }
		return { id, outcome: "ran", exit, wallS };
	});
	return { complete: problems.length === 0, problems, tasks };
}

/**
 * Codex CR-08: one round's scores, built from its validated task list (roundCompleteness), never from a directory scan.
 * A timeout stays in the denominator at its recorded wall time, with or without a trace; traces of other runs are
 * ignored. A grade that contradicts the run (a timeout graded as a pass) or names a run outside the round is a problem;
 * runs without a grade are listed so the round is not aggregated as if they failed.
 */
export function roundScores(input: {
	label: string; tasks: readonly RoundTask[];
	traces: Readonly<Record<string, readonly TraceEvent[] | undefined>>;
	grades: Readonly<Record<string, Grade>>;
}): { scores: TraceScore[]; problems: string[]; ungraded: string[] } {
	const keyOf = (id: string) => `${id}-${input.label}`;
	const scores = input.tasks.map((task) => {
		const score = scoreTrace(keyOf(task.id), input.traces[task.id] ?? []);
		return task.outcome === "timeout" && task.wallS !== undefined ? { ...score, elapsedMs: Math.max(score.elapsedMs, task.wallS * 1000) } : score;
	});
	const keys = new Set(input.tasks.map((task) => keyOf(task.id)));
	const problems: string[] = [];
	for (const task of input.tasks) if (task.outcome === "timeout" && input.grades[keyOf(task.id)]?.pass) problems.push(`${keyOf(task.id)} timed out but is graded as a pass`);
	for (const key of Object.keys(input.grades)) if (key.endsWith(`-${input.label}`) && !keys.has(key)) problems.push(`${key} is graded but is not a task of this round`);
	return { scores, problems, ungraded: [...keys].filter((key) => !input.grades[key]) };
}
