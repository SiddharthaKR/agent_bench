import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import type { EntryStatus, LibraryEntry } from "./types.ts";

export const DEFAULT_LIBRARY_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../library/errors");

const ID = /^[a-z0-9][a-z0-9-]{0,79}$/;
const STATUSES: readonly string[] = ["candidate", "confirmed", "rejected"];
const CHECKS: readonly string[] = ["compile", "sim", "command", "symptom", "any"];
const SOURCES: readonly string[] = ["builtin", "manual", "run", "cloud", "user"];
const MAX_PATTERN = 300;

export function libraryDir(dir?: string): string {
	return path.resolve(dir ?? process.env.AGENT_BENCH_LIBRARY_DIR ?? DEFAULT_LIBRARY_DIR);
}

function text(value: unknown, label: string, problems: string[]): void {
	if (typeof value !== "string" || !value.trim()) problems.push(`${label} must be a non-empty string.`);
}

function regex(value: unknown, flags: string, label: string, problems: string[]): void {
	if (typeof value !== "string" || !value) return void problems.push(`${label} must be a non-empty string.`);
	if (value.length > MAX_PATTERN) return void problems.push(`${label} is longer than ${MAX_PATTERN} characters.`);
	try { new RegExp(value, flags); } catch { problems.push(`${label} is not a valid regular expression.`); }
}

/** Returns the reasons an entry is not acceptable; an empty list means it is valid. */
export function validateEntry(value: unknown): string[] {
	const problems: string[] = [];
	if (typeof value !== "object" || value === null || Array.isArray(value)) return ["The entry must be an object."];
	const entry = value as Record<string, unknown>;
	if (typeof entry.id !== "string" || !ID.test(entry.id)) problems.push("id must be lowercase letters, digits and dashes (at most 80 characters).");
	for (const key of ["title", "tool", "language", "cause", "fix"]) text(entry[key], key, problems);
	if (typeof entry.check !== "string" || !CHECKS.includes(entry.check)) problems.push(`check must be one of ${CHECKS.join(", ")}.`);
	if (typeof entry.status !== "string" || !STATUSES.includes(entry.status)) problems.push("status must be candidate, confirmed or rejected.");
	if (typeof entry.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(entry.date)) problems.push("date must be YYYY-MM-DD.");
	if (entry.hint !== undefined) text(entry.hint, "hint", problems);
	const source = entry.source as Record<string, unknown> | undefined;
	if (typeof source !== "object" || source === null) problems.push("source (where the entry comes from) is required.");
	else {
		if (typeof source.kind !== "string" || !SOURCES.includes(source.kind)) problems.push(`source.kind must be one of ${SOURCES.join(", ")}.`);
		text(source.ref, "source.ref", problems);
	}
	const pattern = entry.pattern as Record<string, unknown> | undefined;
	if (typeof pattern !== "object" || pattern === null) problems.push("pattern is required.");
	else {
		const flags = typeof pattern.flags === "string" ? pattern.flags : "i";
		if (!/^[imsu]*$/.test(flags)) problems.push("pattern.flags may only contain i, m, s and u.");
		else {
			if (pattern.text !== undefined) regex(pattern.text, flags, "pattern.text", problems);
			if (pattern.line !== undefined) regex(pattern.line, typeof pattern.lineFlags === "string" ? pattern.lineFlags : flags, "pattern.line", problems);
		}
		if (pattern.symptom !== undefined) text(pattern.symptom, "pattern.symptom", problems);
		if (pattern.text === undefined && pattern.symptom === undefined && pattern.detector === undefined) problems.push("pattern needs text, symptom or detector.");
	}
	return problems;
}

function parse(file: string): LibraryEntry | undefined {
	try {
		const value = JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
		return validateEntry(value).length === 0 ? value as LibraryEntry : undefined;
	} catch {
		return undefined;
	}
}

/** Reads every valid entry; a broken file is skipped so one bad edit cannot disable the library. */
export function loadEntries(dir?: string): LibraryEntry[] {
	const root = libraryDir(dir);
	let names: string[];
	try { names = fs.readdirSync(root).filter((name) => name.endsWith(".json")).sort(); } catch { return []; }
	const entries: LibraryEntry[] = [];
	for (const name of names) {
		const entry = parse(path.join(root, name));
		if (entry && `${entry.id}.json` === name) entries.push(entry);
	}
	return entries;
}

export function getEntry(id: string, dir?: string): LibraryEntry | undefined {
	return ID.test(id) ? loadEntries(dir).find((entry) => entry.id === id) : undefined;
}

function fileOf(id: string, dir?: string): string {
	if (!ID.test(id)) throw new Error(`Unsafe entry id: ${id}`);
	return path.join(libraryDir(dir), `${id}.json`);
}

/** Writes through a temporary file so a crash never leaves half an entry. */
export function writeEntry(entry: LibraryEntry, dir?: string): void {
	const problems = validateEntry(entry);
	if (problems.length) throw new Error(`Invalid library entry: ${problems.join(" ")}`);
	const file = fileOf(entry.id, dir);
	fs.mkdirSync(path.dirname(file), { recursive: true });
	const temp = `${file}.${process.pid}.tmp`;
	fs.writeFileSync(temp, `${JSON.stringify(entry, null, "\t")}\n`);
	fs.renameSync(temp, file);
}

export function deleteEntry(id: string, dir?: string): boolean {
	const file = fileOf(id, dir);
	if (!fs.existsSync(file)) return false;
	fs.unlinkSync(file);
	return true;
}

/** The user marks an entry rejected (or back to candidate). Confirming needs evidence: use confirmEntry. */
export function setStatus(id: string, status: Exclude<EntryStatus, "confirmed">, dir?: string): LibraryEntry {
	const entry = getEntry(id, dir);
	if (!entry) throw new Error(`No library entry ${id}.`);
	const next: LibraryEntry = { ...entry, status };
	delete next.confirmedBy;
	delete next.confirmedDate;
	writeEntry(next, dir);
	return next;
}
