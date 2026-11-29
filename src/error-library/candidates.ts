import { createHash } from "node:crypto";
import { matchEntries, type LibraryContext } from "./match.ts";
import { getEntry, loadEntries, validateEntry, writeEntry } from "./store.ts";
import type { CheckKind, LibraryEntry, Observation } from "./types.ts";

const ERROR_LINE = /\b(?:error|failed|fatal|critical|mismatch)\b/i;
const SECRET = /\b(?:password|passwd|token|secret|api[_-]?key|authorization)\b\s*[=:]\s*\S+/gi;
const FILE_TOKEN = /(?:[A-Za-z]:)?[\w./\\-]+\.(?:v|sv|vh|svh|tcl|xdc|c|cc|cpp|h|py|csv|json)(?::\d+)*/g;
const QUOTED = /(['"`])[^'"`]*\1/g;
const FILE_MARK = "\u0001";
const QUOTE_MARK = "\u0002";
const NUMBER_MARK = "\u0003";

function today(): string {
	return new Date().toISOString().slice(0, 10);
}

/** Removes anything that looks like a credential before a line is stored in the shared library. */
export function scrub(text: string): string {
	return text.replace(SECRET, "<redacted>");
}

/** Turns one error line into a narrow pattern: file names, quoted names and numbers become wildcards. */
export function patternFromLine(line: string): string {
	const marked = scrub(line).slice(0, 160)
		.replace(FILE_TOKEN, FILE_MARK)
		.replace(QUOTED, QUOTE_MARK)
		.replace(/\d+/g, NUMBER_MARK);
	return marked
		.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
		.replace(/\s+/g, "\\s+")
		.split(FILE_MARK).join("\\S+")
		.split(QUOTE_MARK).join("['\"`][^'\"`]*['\"`]")
		.split(NUMBER_MARK).join("\\d+");
}

function firstError(lines: string[]): string | undefined {
	return lines.find((line) => ERROR_LINE.test(line)) ?? lines[0];
}

/** The same check seen again later: a pass here is a pass of the check that failed. */
export interface CheckResult {
	check: Exclude<CheckKind, "symptom">;
	/** Identifies the check, for example the compiled file list or a workflow step id. A pass of a different key proves nothing. */
	key: string;
	ok: boolean;
	/** Error message lines when it failed. */
	lines: string[];
	tool?: string;
	language?: string;
}

/**
 * Confirms a candidate. Needs a fresh run: not the run that proposed it and not the run that
 * last confirmed it. Returns the updated entry, or undefined when it may not be confirmed.
 */
export function confirmEntry(id: string, runId: string | undefined, dir?: string): LibraryEntry | undefined {
	const entry = getEntry(id, dir);
	if (!entry || entry.status !== "candidate" || !runId || entry.source.run === runId) return undefined;
	const next: LibraryEntry = { ...entry, status: "confirmed", confirmedBy: runId, confirmedDate: today() };
	writeEntry(next, dir);
	return next;
}

function newCandidate(result: CheckResult, line: string, runId: string | undefined): LibraryEntry {
	const pattern = patternFromLine(line);
	const id = `cand-${result.check}-${createHash("sha1").update(`${result.check}\n${pattern}`).digest("hex").slice(0, 10)}`;
	return {
		id,
		title: `Candidate: ${scrub(line).slice(0, 80)}`,
		check: result.check,
		tool: result.tool ?? "any",
		language: result.language ?? (result.check === "command" ? "any" : "Verilog/SystemVerilog"),
		pattern: { text: pattern },
		cause: "Not known yet. A check failed with this message and a later run of the same check passed.",
		fix: "An edit between the failing and the passing run made the check pass. Look at that run to see the change, then replace this text with the actual fix.",
		source: { kind: "run", ref: `${result.check} check, run ${runId ?? "unknown"}`, ...(runId ? { run: runId } : {}) },
		status: "candidate",
		date: today(),
	};
}

/**
 * Feed every check result here. A failure is remembered; a later pass of the same check proposes a
 * candidate (when collecting), or confirms the candidates that matched the failure when this is a
 * fresh run. Never throws and never changes what the check reports.
 */
export function observeCheck(context: LibraryContext | undefined, result: CheckResult): void {
	if (!context?.collect || !context.pending) return;
	try {
		if (!result.ok) {
			if (result.lines.length === 0) return;
			const obs: Observation = { check: result.check, tool: result.tool, language: result.language, text: result.lines };
			const matched = matchEntries(loadEntries(context.dir), obs, { statuses: ["candidate"], limit: 5 }).map((entry) => entry.id);
			context.pending.set(result.key, { lines: result.lines.slice(0, 10), tool: result.tool, matched });
			return;
		}
		const failure = context.pending.get(result.key);
		if (!failure) return;
		context.pending.delete(result.key);
		for (const id of failure.matched) confirmEntry(id, context.runId, context.dir);
		const line = firstError(failure.lines);
		if (!line) return;
		const obs: Observation = { check: result.check, tool: failure.tool, language: result.language, text: failure.lines };
		// A known entry (confirmed, candidate or rejected) already covers this error: do not add a duplicate or retry a rejected one.
		if (matchEntries(loadEntries(context.dir), obs, { statuses: ["candidate", "confirmed", "rejected"], limit: 1 }).length > 0) return;
		const entry = newCandidate({ ...result, tool: failure.tool }, line, context.runId);
		if (!getEntry(entry.id, context.dir)) writeEntry(entry, context.dir);
	} catch { /* The library must never change a check result. */ }
}

/**
 * Hook for item 10's cloud helper. A cloud explanation is only a proposal: nothing is stored
 * until the user approves it, and it is stored as a candidate, never as confirmed.
 */
export function storeCloudCandidate(draft: Omit<LibraryEntry, "status" | "date" | "source"> & { source?: LibraryEntry["source"] }, approval: { approved: boolean }, dir?: string): { stored: boolean; reason?: string; entry?: LibraryEntry } {
	if (!approval.approved) return { stored: false, reason: "The user has not approved this cloud-helper proposal." };
	const entry: LibraryEntry = {
		...draft,
		title: scrub(draft.title),
		cause: scrub(draft.cause),
		fix: scrub(draft.fix),
		source: { kind: "cloud", ref: draft.source?.ref ?? "cloud helper explanation", ...(draft.source?.section ? { section: draft.source.section } : {}) },
		status: "candidate",
		date: today(),
	};
	const problems = validateEntry(entry);
	if (problems.length) return { stored: false, reason: problems.join(" ") };
	if (getEntry(entry.id, dir)) return { stored: false, reason: `An entry ${entry.id} already exists.` };
	writeEntry(entry, dir);
	return { stored: true, entry };
}
