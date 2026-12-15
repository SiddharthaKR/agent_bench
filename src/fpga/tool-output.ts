import type { SimOutcome, VerificationCheck, VerificationKind, VerificationResource, VerificationSummary } from "../shared/api.ts";

const ICARUS_ERROR_RE = /^\S+:\d+: (?:syntax error|error:)/;
const SIM_PASS_RE = /\bPASS(?:ED)?\b/i;

/** First compile/lint error line from Icarus, Verilator or Vivado (xvlog/synth) output. */
export function parseFirstError(text: string): string | undefined {
	for (const raw of text.split(/\r?\n/)) {
		const line = raw.trim();
		if (/^(?:ERROR|CRITICAL WARNING):\s*\[/.test(line) || /^%Error\b/.test(line) || ICARUS_ERROR_RE.test(line)) return line;
	}
	return undefined;
}

/**
 * Outcome of a run_sim result recorded before simOutcome existed (saved sessions and traces), read only from the
 * runner's own wording. Undefined when the text says nothing decisive; the caller then falls back to parseSimResult.
 */
export function simOutcomeFromText(text: string, ok: boolean): SimOutcome | undefined {
	// Anchored to whole lines: a testbench line such as "FAIL: ack timed out" is a design failure, not a timeout.
	if (/^(?:No effective checks ran\b|Simulation finished with no PASS or FAIL lines\.)/m.test(text)) return { status: "incomplete" };
	if (ok) return undefined;
	if (/^The (?:simulator|compiler) "[^"\n]*" is not installed on this machine\.$/m.test(text)) return { status: "unavailable" };
	if (/^(?:Simulation|Compile) timed out after \d+ s\./m.test(text)) return { status: "timeout" };
	return undefined;
}

/** A run that neither passed nor failed the design: nothing about the DUT can be concluded from it. */
export function isInconclusiveSim(outcome: SimOutcome | undefined): boolean {
	return outcome !== undefined && (outcome.status === "timeout" || outcome.status === "unavailable" || outcome.status === "incomplete");
}

const FAIL_WORD_RE = /\b(?:fail(?:ed|ure|ures)?|errors?|mismatch(?:es)?|fatal\w*)\b|\$(?:error|fatal)|\bassertion\b(?!\s+(?:holds?|passed|ok|succeeded)\b)/i;
/** A count of zero ("0 failed", "FAIL: 0", "0 TESTS FAILED", "0 errors") reports no failure. */
const ZERO_COUNT_RE = /\b0\s+(?:\w+\s+)?(?:fail(?:ed|ures?)?|errors?|mismatch(?:es)?)\b|\b(?:fail(?:ed|ures?)?|errors?|mismatch(?:es)?)\s*[:=]\s*0\b/gi;

/** True for a testbench output line that reports a failure. Zero counts and PASS lines that merely mention a word like "error" do not. */
export function isFailureLine(line: string): boolean {
	if (/^\s*\[?PASS(?:ED)?\b/i.test(line)) return false;
	return FAIL_WORD_RE.test(line.replace(ZERO_COUNT_RE, ""));
}

/** Simulation verdict from testbench output; undefined when the output says neither. */
export function parseSimResult(text: string): { status: "pass" | "fail"; firstFailure?: string } | undefined {
	const fail = text.split(/\r?\n/).map((l) => l.trim()).find(isFailureLine);
	if (fail) return { status: "fail", firstFailure: fail };
	return SIM_PASS_RE.test(text) ? { status: "pass" } : undefined;
}

/** Worst setup slack from a Vivado timing summary table or `WNS=` log lines (last one wins). */
export function parseTimingSummary(text: string): { worstSlackNs: number } | undefined {
	const lines = text.split(/\r?\n/);
	const head = lines.findIndex((l) => /WNS\(ns\)/.test(l));
	if (head >= 0) {
		for (const row of lines.slice(head + 1, head + 4)) {
			const m = row.match(/^\s*(-?\d+(?:\.\d+)?)\s/);
			if (m) return { worstSlackNs: Number(m[1]) };
		}
	}
	const all = [...text.matchAll(/\bWNS\s*=\s*(-?\d+(?:\.\d+)?)/g)];
	return all.length ? { worstSlackNs: Number(all.at(-1)![1]) } : undefined;
}

const RESOURCE_ROWS: [VerificationResource, RegExp][] = [
	["lut", /^(?:CLB|Slice) LUTs\*?$/],
	["ff", /^(?:CLB|Slice) Registers$/],
	["bram", /^Block RAM Tile$/],
	["uram", /^URAM$/],
	["dsp", /^DSPs$/],
];

/** LUT/FF/BRAM/URAM/DSP "Used" counts from a Vivado utilization report; only rows present are returned. */
export function parseUtilization(text: string): Partial<Record<VerificationResource, number>> | undefined {
	const out: Partial<Record<VerificationResource, number>> = {};
	for (const line of text.split(/\r?\n/)) {
		const cells = line.split("|").map((c) => c.trim());
		if (cells.length < 4 || !/^\d+(?:\.\d+)?$/.test(cells[2]!)) continue;
		for (const [key, re] of RESOURCE_ROWS) if (re.test(cells[1]!) && out[key] === undefined) out[key] = Number(cells[2]);
	}
	return Object.keys(out).length ? out : undefined;
}

export interface CheckOutputInput {
	kind: VerificationKind;
	name: string;
	command: string;
	output: string;
	/** What the runner established; read before any text. */
	simOutcome?: SimOutcome;
	/** null: the command did not run to completion. */
	exitCode: number | null;
	toolVersion?: string;
	targetClockNs?: number;
	artifacts?: string[];
}

/** Turn raw tool output into one evidence check; absent facts stay absent. */
export function checkFromOutput(input: CheckOutputInput): VerificationCheck {
	const { kind, output } = input;
	const timing = parseTimingSummary(output);
	const resources = parseUtilization(output);
	const outcome = kind === "simulation" ? input.simOutcome ?? simOutcomeFromText(output, input.exitCode === 0) : undefined;
	const sim = kind === "simulation" && !outcome ? parseSimResult(output) : undefined;
	let status: VerificationCheck["status"];
	let firstFailure: string | undefined;
	if (input.exitCode === null && !output.trim()) status = "not_run";
	else if (isInconclusiveSim(outcome)) status = "not_run";
	else if (outcome?.status === "failed" || outcome?.status === "compile-error") { status = "fail"; firstFailure = parseSimResult(output)?.firstFailure ?? parseFirstError(output) ?? output.split(/\r?\n/).find((l) => l.trim())?.trim(); }
	else if (sim?.status === "fail") { status = "fail"; firstFailure = sim.firstFailure; }
	else if (kind === "timing" && timing && timing.worstSlackNs < 0) { status = "fail"; firstFailure = `WNS ${timing.worstSlackNs} ns`; }
	else if (input.exitCode !== 0 && input.exitCode !== null) { status = "fail"; firstFailure = parseFirstError(output) ?? output.split(/\r?\n/).find((l) => l.trim())?.trim(); }
	else if (parseFirstError(output)) { status = "fail"; firstFailure = parseFirstError(output); }
	// A timing check that produced no slack proves nothing.
	else status = kind === "timing" && !timing ? "not_run" : "pass";
	return {
		stepId: input.name,
		name: input.name,
		kind,
		status,
		command: input.command,
		expectation: "success",
		ms: 0,
		...(firstFailure ? { firstFailure } : {}),
		...(input.toolVersion ? { toolVersion: input.toolVersion } : {}),
		...(input.artifacts?.length ? { artifacts: input.artifacts } : {}),
		...(timing ? { timing: { ...timing, ...(input.targetClockNs !== undefined ? { targetClockNs: input.targetClockNs } : {}) } } : {}),
		...(resources ? { resources } : {}),
	};
}

type DeltaKey = keyof NonNullable<VerificationSummary["deltas"]>;

function metrics(checks: readonly VerificationCheck[]): Partial<Record<DeltaKey, number>> {
	const out: Partial<Record<DeltaKey, number>> = {};
	for (const check of checks) {
		Object.assign(out, check.resources);
		if (check.timing) out.worstSlackNs = check.timing.worstSlackNs;
		if (check.hls?.ii !== undefined) out.ii = check.hls.ii;
		if (check.hls?.latencyCycles !== undefined) out.latencyCycles = check.hls.latencyCycles;
	}
	return out;
}

/** Attach candidate-minus-baseline deltas for metrics present on both sides. */
export function withDeltas(candidate: VerificationSummary, baseline: readonly VerificationCheck[]): VerificationSummary {
	const base = metrics(baseline);
	const cand = metrics(candidate.checks);
	const deltas: NonNullable<VerificationSummary["deltas"]> = {};
	for (const key of Object.keys(cand) as (keyof typeof cand)[]) {
		if (base[key] !== undefined) deltas[key] = Math.round((cand[key]! - base[key]!) * 1000) / 1000;
	}
	return Object.keys(deltas).length ? { ...candidate, deltas } : candidate;
}

export interface CompletionPolicy {
	sourceEdit: boolean;
	required: readonly VerificationKind[];
}

/** A source edit is "verified" only when every required check kind has run and passed and nothing else fails. */
export function evaluateCompletion(summary: VerificationSummary, policy: CompletionPolicy): { state: "verified" | "unverified"; missing: string[] } {
	if (!policy.sourceEdit) return { state: "verified", missing: [] };
	if (policy.required.length === 0) return { state: "unverified", missing: ["No required checks configured"] };
	const missing: string[] = [];
	const seen = new Set<VerificationKind>();
	const note = (kind: VerificationKind) => {
		if (seen.has(kind)) return;
		const checks = summary.checks.filter((c) => c.kind === kind || c.status === "pass" && c.satisfies?.includes(kind));
		const state = checks.some((c) => c.status === "fail") ? "FAIL" : checks.length > 0 && checks.every((c) => c.status === "pass") ? "" : "NOT RUN";
		if (state) { seen.add(kind); missing.push(`${kind}: ${state}`); }
	};
	for (const kind of policy.required) note(kind);
	for (const check of summary.checks) if (check.status === "fail") note(check.kind);
	return { state: missing.length === 0 ? "verified" : "unverified", missing };
}
