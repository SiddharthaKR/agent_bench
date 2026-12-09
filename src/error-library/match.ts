import { loadEntries } from "./store.ts";
import type { EntryStatus, LibraryEntry, Observation } from "./types.ts";

/** Hard limit from the plan: at most this many library hints under one error. */
export const MAX_HINTS = 2;
const MAX_HINT_CHARS = 320;

/** Exact wording from the plan, so the model and the user treat a hint as a suggestion, not a fact. */
export const PROVENANCE = "Hint from the error library (a database of known error patterns and fixes collected from earlier runs; it may not apply to this design): ";

function flagsOf(entry: LibraryEntry): string {
	return entry.pattern.flags ?? "i";
}

function sameTool(entry: LibraryEntry, tool?: string): boolean {
	return !tool || entry.tool === "any" || entry.tool.toLowerCase() === tool.toLowerCase();
}

function sameLanguage(entry: LibraryEntry, language?: string): boolean {
	return !language || entry.language === "any" || entry.language.toLowerCase() === language.toLowerCase();
}

function sameCheck(entry: LibraryEntry, check: string): boolean {
	return entry.check === "any" || entry.check === check;
}

/** How well an entry fits, or 0 when it does not match. Symptom hits rank above message-text hits. */
function score(entry: LibraryEntry, obs: Observation): number {
	if (!sameCheck(entry, obs.check) || !sameTool(entry, obs.tool) || !sameLanguage(entry, obs.language)) return 0;
	let points = 0;
	if (entry.pattern.symptom && obs.symptoms?.includes(entry.pattern.symptom)) points += 3;
	if (entry.pattern.text) {
		const regex = new RegExp(entry.pattern.text, flagsOf(entry));
		if ((obs.text ?? []).some((line) => regex.test(line))) points += 2;
	}
	if (points === 0) return 0;
	return points + (entry.tool !== "any" && obs.tool ? 1 : 0);
}

export interface QueryOptions {
	dir?: string;
	/** Default: confirmed only. Item 12's debug advisor may ask for candidates too, but must show them as unconfirmed. */
	statuses?: EntryStatus[];
	limit?: number;
}

/** Entries that fit an observation, best first. Built-in entries are not returned: their hints are emitted by the old code paths. */
export function matchEntries(entries: LibraryEntry[], obs: Observation, options: Pick<QueryOptions, "statuses" | "limit"> = {}): LibraryEntry[] {
	const statuses = options.statuses ?? ["confirmed"];
	return entries
		.filter((entry) => !entry.builtin && statuses.includes(entry.status))
		.map((entry) => ({ entry, points: score(entry, obs) }))
		.filter((hit) => hit.points > 0)
		.sort((a, b) => b.points - a.points || a.entry.id.localeCompare(b.entry.id))
		.slice(0, options.limit ?? MAX_HINTS)
		.map((hit) => hit.entry);
}

/** For item 12's debug advisor (and anything else that wants sources, not just hint text). */
export function queryLibrary(obs: Observation, options: QueryOptions = {}): LibraryEntry[] {
	return matchEntries(loadEntries(options.dir), obs, options);
}

export function formatHint(entry: LibraryEntry): string {
	const body = (entry.hint ?? entry.fix).replace(/\s+/g, " ").trim();
	return `${PROVENANCE}${body.length > MAX_HINT_CHARS ? `${body.slice(0, MAX_HINT_CHARS - 1)}…` : body}`;
}

export interface LibraryContext {
	/** Show confirmed library hints under failing checks. */
	hints: boolean;
	/** Propose candidates from a failed check followed by a passing one. */
	collect: boolean;
	/** Folder of entries; default library/errors in the repo. */
	dir?: string;
	/** Id of the session or workflow run, used to tell a fresh run from the one that proposed a candidate. */
	runId?: string;
	/** Failures waiting for a pass, per check key. Created by makeLibraryContext. */
	pending?: Map<string, { lines: string[]; tool?: string; matched: string[] }>;
}

export function makeLibraryContext(options: { hints?: boolean; collect?: boolean; dir?: string; runId?: string } = {}): LibraryContext {
	return { hints: options.hints === true, collect: options.collect === true, dir: options.dir, runId: options.runId, pending: new Map() };
}

/** The hint lines to append under a failing check: none when the switch is off, at most two otherwise. */
export function libraryHints(obs: Observation, context?: LibraryContext): string[] {
	if (!context?.hints) return [];
	return matchEntries(loadEntries(context.dir), obs).map(formatHint);
}

// ---------- Built-in entries: the former in-code compile and simulation hints ----------

let builtins: LibraryEntry[] | undefined;

function builtinEntries(): LibraryEntry[] {
	if (builtins) return builtins;
	const loaded = loadEntries()
		.filter((entry) => entry.builtin)
		.sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.id.localeCompare(b.id));
	// A failed read (for example a busy disk) must not leave the built-in hints off for the whole process.
	if (loaded.length > 0) builtins = loaded;
	return loaded;
}

function builtinHint(id: string): string | undefined {
	const entry = builtinEntries().find((item) => item.id === id);
	return entry && (entry.hint ?? entry.fix);
}

export function insideBody(text: string): boolean {
	const source = text.replace(/"(?:\\.|[^"\\])*"|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, " ");
	let subprogram = false;
	let procedural = false;
	let depth = 0;
	for (const token of source.match(/\b(?:task|function|endtask|endfunction|initial|always|begin|end)\b|;/g) ?? []) {
		if (token === "task" || token === "function") subprogram = true;
		else if (token === "endtask" || token === "endfunction") subprogram = false;
		else if (token === "initial" || token === "always") { procedural = true; depth = 0; }
		else if (procedural && token === "begin") depth++;
		else if (procedural && token === "end" && --depth <= 0) procedural = false;
		else if (procedural && token === ";" && depth === 0) procedural = false;
	}
	return subprogram || procedural;
}

export function insideAlways(text: string): boolean {
	const clean = text.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/\/\/[^\n]*/g, " ").replace(/"(?:\\.|[^"\\])*"/g, " ");
	let active = false;
	let depth = 0;
	for (const token of clean.match(/\balways\b|\bbegin\b|\bend\b|;/g) ?? []) {
		if (token === "always") { active = true; depth = 0; }
		else if (active && token === "begin") depth++;
		else if (active && token === "end" && --depth <= 0) active = false;
		else if (active && token === ";" && depth === 0) active = false;
	}
	return active;
}

/** Hint for one compiler message and the source line it points at (no "Hint: " prefix). */
export function compileRuleHint(message: string, line: string, prefix: string, testbench: boolean): string | undefined {
	for (const entry of builtinEntries()) {
		const { pattern } = entry;
		if (entry.check !== "compile" || !pattern.text) continue;
		const flags = flagsOf(entry);
		if (pattern.context?.includes("testbench") && !testbench) continue;
		if (!new RegExp(pattern.text, flags).test(message)) continue;
		if (pattern.line && !new RegExp(pattern.line, pattern.lineFlags ?? flags).test(line)) continue;
		if (pattern.context?.includes("in-body") && !insideBody(prefix)) continue;
		if (pattern.context?.includes("in-always") && !insideAlways(prefix)) continue;
		return entry.hint ?? entry.fix;
	}
	return undefined;
}

function messageRuleHint(message: string, only: "messageOnly" | "diagnostic"): string | undefined {
	for (const entry of builtinEntries()) {
		if (entry.check !== "compile" || !entry.pattern.text || !entry.pattern[only]) continue;
		if (new RegExp(entry.pattern.text, flagsOf(entry)).test(message)) return entry.hint ?? entry.fix;
	}
	return undefined;
}

/** Message-only hints (include file, concatenation width). */
export function diagnosticRuleHint(message: string): string | undefined {
	return messageRuleHint(message, "diagnostic");
}

/** Message-only hints that need no source line (also used for build-log problem rows). */
export function lineRuleHint(message: string): string | undefined {
	return messageRuleHint(message, "messageOnly");
}

/** Text of a built-in simulation hint; "{value}" is replaced when given. */
export function simRuleHint(id: "sim-late-output" | "sim-x-value" | "sim-saturation" | "sim-early-output" | "sim-stuck-output" | "sim-x-after-reset", value?: string): string {
	const text = builtinHint(id) ?? "";
	return value === undefined ? text : text.split("{value}").join(value);
}
