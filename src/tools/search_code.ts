import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { ToolSpec } from "../types.ts";
import { GENERATED_DIR, inGeneratedDir, resolveInWorkspace, SKIP_DIRS } from "./paths.ts";
import { ripgrepCandidates, ripgrepNeedle } from "./ripgrep.ts";

const MAX_MATCHES = 50;
const MAX_FILE_BYTES = 1024 * 1024;
/** A file named as path (a timing report, a run log) may be larger. */
const MAX_NAMED_FILE_BYTES = 64 * 1024 * 1024;
const MAX_FILES = 5000;
const MAX_MS = 10_000;
/** The extra project scan after a named path has no match stays short. */
const WIDEN_MS = 3_000;
const MAX_LINE = 200;

/** Turns a simple glob (`*.ts`, `src/**\/*.v`, `*.{v,sv}`) into a regex. */
function globRegex(glob: string): RegExp {
	let out = "";
	for (let i = 0; i < glob.length; i++) {
		const c = glob[i]!;
		if (c === "*") {
			if (glob[i + 1] === "*") { out += ".*"; i++; if (glob[i + 1] === "/") i++; } else out += "[^/]*";
		} else if (c === "?") out += "[^/]";
		else if (c === "{") out += "(?:";
		else if (c === "}") out += ")";
		else if (c === ",") out += /\{[^}]*$/.test(glob.slice(0, i)) ? "|" : ",";
		else out += c.replace(/[.+^$()|[\]\\]/g, "\\$&");
	}
	return new RegExp(`^${out}$`, "i");
}

/** The regex to search with, and whether the pattern had to be read as plain text because it is not a valid regex. */
function patternRegex(pattern: string, ignoreCase: boolean, literal: boolean): { re: RegExp; invalid: boolean } {
	const plain = () => new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), ignoreCase ? "i" : "");
	if (literal) return { re: plain(), invalid: false };
	try { return { re: new RegExp(pattern, ignoreCase ? "i" : ""), invalid: false }; } catch { return { re: plain(), invalid: true }; }
}

/**
 * The text inside one matching pair of quotes or backticks around the whole pattern, if there is one. Several quoted
 * terms joined by "or", commas or bars ("LMK" or "LMX") become a regular expression for any of them; "and" stays as written.
 */
const unquoted = (pattern: string): string | undefined => {
	const term = /\s*(["'`])([^"'`]+)\1\s*/y;
	const terms: string[] = [];
	let at = 0;
	for (;;) {
		term.lastIndex = at;
		const m = term.exec(pattern);
		if (!m) break;
		terms.push(m[2]!);
		at = term.lastIndex;
		const sep = /(?:or|\||,)\s*/iy;
		sep.lastIndex = at;
		if (!sep.exec(pattern)) break;
		at = sep.lastIndex;
	}
	if (terms.length >= 2 && at === pattern.length) return terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
	return /^(["'`])(.+)\1$/s.exec(pattern)?.[2];
};

const truthy = (value: unknown) => value === true || /^(true|yes|1)$/i.test(String(value ?? ""));

export const searchCode: ToolSpec = {
	name: "search_code",
	summary: "Search the project's text files for a regex, or exact text with literal=true. Prints path:line: text. Generated Vivado folders (.Xil, *.runs, *.cache, *.sim) are searched only when named as path.",
	args: [
		{ name: "pattern", type: "string", required: true, help: "regular expression; plain text if it is not a valid regex" },
		{ name: "path", type: "string", required: false, help: "folder or file to search, default the whole project" },
		{ name: "glob", type: "string", required: false, help: "only files matching this, for example *.sv or src/**/*.ts" },
		{ name: "ignore_case", type: "string", required: false, help: "true to ignore upper/lower case" },
		{ name: "literal", type: "string", required: false, help: "true to search the pattern as exact text, for example data[7]" },
	],
	async run(args, ctx) {
		const pattern = String(args.pattern ?? "");
		if (pattern === "") return { ok: false, text: "search_code needs a pattern." };
		const start = String(args.path ?? "").trim() === "" ? undefined : resolveInWorkspace(ctx.workspace, String(args.path));
		if (start && !start.ok) return { ok: false, text: start.text };
		const root = start ? start.abs : path.resolve(ctx.workspace);
		const base = start ? start.rel : "";
		const { re, invalid } = patternRegex(pattern, truthy(args.ignore_case), truthy(args.literal));
		const glob = String(args.glob ?? "").trim();
		const globRe = glob ? globRegex(glob) : undefined;
		const wholePath = glob.includes("/");
		// A path naming a generated folder (or one inside it) searches everything under it.
		const namedGenerated = inGeneratedDir(base);

		let rootStat;
		try { rootStat = await fs.stat(root); } catch { return { ok: false, text: `Not found: ${base || "."}` }; }

		// Names, once per call the model made (not for the widened or unquoted retries).
		const nameRe = (() => { const inner = unquoted(pattern); return inner === undefined || truthy(args.literal) ? re : patternRegex(inner, truthy(args.ignore_case), false).re; })();
		// RV2: with no text match the name scan may climb past the enclosing folder (never to the project root).
		const nameGlob = globRe ? (rel: string) => globRe.test(wholePath ? rel : path.basename(rel)) : undefined;
		const withNames = async (text: string, climb = false) => {
			const names = base && !args.__widened && !args.__count && ctx.widenSearch !== false ? await namesMatching(base, rootStat.isDirectory(), nameRe, ctx.workspace, { climb, ...(nameGlob ? { glob: nameGlob } : {}) }) : "";
			return names ? `${text}\n${names}` : text;
		};
		const hits: string[] = [];
		let total = 0;
		let files = 0;
		let stopped = "";
		const large: string[] = [];
		const budgetMs = Number(args.__maxMs) > 0 ? Number(args.__maxMs) : MAX_MS;
		const deadline = Date.now() + budgetMs;
		const selected: { abs: string; rel: string; named: boolean }[] = [];
		let candidates: Set<string> | undefined;

		async function scan(abs: string, rel: string, named = false): Promise<void> {
			if (globRe && !globRe.test(wholePath ? rel : path.basename(rel))) return;
			files++;
			let buf: Buffer;
			try {
				if ((await fs.stat(abs)).size > (named ? MAX_NAMED_FILE_BYTES : MAX_FILE_BYTES)) { large.push(rel); return; }
				if (candidates && !candidates.has(rel)) return;
				buf = await fs.readFile(abs);
			} catch { return; }
			if (buf.subarray(0, 8000).includes(0)) return;
			const lines = buf.toString("utf8").split(/\r?\n/);
			for (let i = 0; i < lines.length; i++) {
				if (!re.test(lines[i]!)) continue;
				total++;
				if (hits.length < MAX_MATCHES) {
					const text = lines[i]!.trim();
					hits.push(`${rel}:${i + 1}: ${text.length > MAX_LINE ? `${text.slice(0, MAX_LINE)}...` : text}`);
				}
			}
		}

		async function walk(abs: string, rel: string): Promise<void> {
			if (stopped) return;
			let entries;
			try { entries = await fs.readdir(abs, { withFileTypes: true }); } catch { return; }
			entries.sort((a, b) => a.name.localeCompare(b.name));
			for (const entry of entries) {
				if (stopped) return;
				if (selected.length >= MAX_FILES) { stopped = `stopped after ${MAX_FILES} files`; return; }
				if (Date.now() > deadline) { stopped = `stopped after ${budgetMs / 1000} s`; return; }
				const childRel = rel ? `${rel}/${entry.name}` : entry.name;
				if (entry.isDirectory()) {
					if (!SKIP_DIRS.has(entry.name.toLowerCase()) && (namedGenerated || !GENERATED_DIR.test(entry.name))) await walk(path.join(abs, entry.name), childRel);
				} else if (entry.isFile() && (!globRe || globRe.test(wholePath ? childRel : path.basename(childRel)))) selected.push({ abs: path.join(abs, entry.name), rel: childRel, named: false });
			}
		}

		if (rootStat.isDirectory()) await walk(root, base);
		else selected.push({ abs: root, rel: base, named: true });
		const needle = ripgrepNeedle(pattern, truthy(args.literal), truthy(args.ignore_case));
		// Small searches avoid process startup. The scanner still owns ordering, limits, binary detection,
		// JS matching and formatting. Native failure never changes the answer or removes the TS fallback.
		if (selected.length >= 64 && needle !== undefined && process.env.AGENT_BENCH_SEARCH_BACKEND !== "typescript") {
			candidates = await ripgrepCandidates(selected.map((file) => file.rel), needle, { cwd: ctx.workspace, deadline, signal: ctx.signal });
		}
		for (const file of selected) {
			if (ctx.signal?.aborted) return { ok: false, text: "Search cancelled." };
			if (Date.now() > deadline) { stopped = `stopped after ${budgetMs / 1000} s`; break; }
			await scan(file.abs, file.rel, file.named);
		}

		const note = stopped ? ` (search ${stopped}; narrow the path)` : "";
		// A skipped file is never reported as having no match.
		const limit = rootStat.isDirectory() ? "1 MB" : "64 MB";
		const skipped = large.length ? `${large.length} file${large.length === 1 ? "" : "s"} over ${limit} ${large.length === 1 ? "was" : "were"} not searched (${large.slice(0, 5).join(", ")}${large.length > 5 ? ", ..." : ""})${rootStat.isDirectory() ? "; name it as path to search it" : ""}` : "";
		if (total === 0) {
			// Models often wrap the pattern in quotes. When the quoted text is nowhere, search the text inside them.
			// One pair only: the retry is marked so it never strips or widens again. literal=true keeps the quotes.
			const inner = args.__unquoted || truthy(args.literal) ? undefined : unquoted(pattern);
			if (inner !== undefined) {
				const again = await searchCode.run({ ...args, pattern: inner, __unquoted: "1", __widened: "1" }, ctx);
				// The hits lead, so a quick reader does not stop at "No matches".
				if (again.ok && !again.text.startsWith("No matches")) return { ok: true, text: await withNames(`${again.text}\n(matches for ${inner}, searched without the surrounding quotes: ${pattern} itself matched nothing)`) };
			}
			const regexNote = invalid ? `; ${pattern} is not a valid regular expression, so it was searched as plain text` : "";
			if (glob && selected.length === 0) return { ok: true, text: `No matches for ${pattern}: no file under ${base || "the project"} matches the glob ${glob}. Search without glob, or use a glob such as *.v or *.py.` };
			const plain = `No matches for ${pattern} in ${files} files searched${regexNote}${note}${skipped ? `; ${skipped}` : ""}.`;
			const nearer = base && !glob && !namedGenerated && !args.__widened && ctx.widenSearch !== false ? await nearestWithMatches(base, inner === undefined ? args : { ...args, pattern: inner }, ctx) : "";
			return { ok: true, text: await withNames(nearer ? `${plain} ${nearer}` : plain, true) };
		}
		const out = [...hits];
		if (total > hits.length) out.push(`${total - hits.length}${stopped ? "+" : ""} more matches not shown; narrow the pattern or path${note}`);
		else if (stopped) out.push(note.trim());
		if (skipped) out.push(`${skipped}.`);
		out.push(...await fabricClockLines(pattern, hits, ctx.workspace));
		if (args.__count) out.push(`${files} files searched`);
		return { ok: true, text: await withNames(out.join("\n")) };
	},
};

const HIT_LINE = /^([^\s:][^:\n]*):\d+: /;

const NAME_ENTRIES = 20_000;
const NAME_MS = 2_000;
const NAME_CAP = 12;
/**
 * Chain-11 t01: the selectable clock frequencies exist only as file names (packages/tics/LMK04828_500.0.txt); the text
 * search never shows a name, and the model searched boards/rfsoc/base. Files whose name matches the pattern under the
 * folder enclosing the searched one (the searched folder itself when it is top-level), never the whole project.
 * RV2: with `climb` (the text search matched nothing) and no name there, one enclosing folder at a time until a name
 * matches, never the project root. Copies of one name are listed once, inside the searched path first. Names only.
 */
export async function namesMatching(base: string, isDir: boolean, re: RegExp, workspace: string, { climb = false, glob, limits = {} }: { climb?: boolean; glob?: (rel: string) => boolean; limits?: { ms?: number; entries?: number } } = {}): Promise<string> {
	const parts = base.replace(/\\/g, "/").split("/").filter(Boolean);
	const searched = (isDir ? parts : parts.slice(0, -1)).join("/");
	let dir = parts.length >= 2 ? parts.slice(0, isDir ? -1 : -2).join("/") || searched : searched;
	if (!dir) return "";
	const ms = limits.ms ?? NAME_MS;
	const maxEntries = limits.entries ?? NAME_ENTRIES;
	const deadline = Date.now() + ms;
	const found: string[] = [];
	let seen = 0;
	let stopped = "";
	const walk = async (rel: string, skip?: string): Promise<void> => {
		let entries;
		try { entries = await fs.readdir(path.join(workspace, rel), { withFileTypes: true }); } catch { return; }
		entries.sort((a, b) => a.name.localeCompare(b.name));
		for (const entry of entries) {
			if (stopped) return;
			if (++seen > maxEntries) { stopped = `${maxEntries} entries`; return; }
			if (Date.now() >= deadline) { stopped = `${ms / 1000} s`; return; }
			const child = `${rel}/${entry.name}`;
			if (entry.isDirectory()) { if (child !== skip && !SKIP_DIRS.has(entry.name.toLowerCase()) && !GENERATED_DIR.test(entry.name)) await walk(child, skip); }
			else if (entry.isFile() && re.test(entry.name) && (!glob || glob(child))) found.push(child);
		}
	};
	await walk(dir);
	for (let up = dir.split("/").slice(0, -1).join("/"); climb && !found.length && !stopped && up; up = up.split("/").slice(0, -1).join("/")) {
		await walk(up, dir);
		dir = up;
	}
	const limit = stopped ? `the name scan stopped after ${stopped}` : "";
	// With text hits an unfinished name scan that found nothing is not worth a line.
	if (!found.length) return limit && climb ? `No file names under ${dir} matched ${re.source} before ${limit}.` : "";
	const inside = (f: string) => searched !== "" && f.startsWith(`${searched}/`);
	const byName = new Map<string, string[]>();
	for (const f of [...found.filter(inside), ...found.filter((f) => !inside(f))]) byName.set(path.posix.basename(f), [...(byName.get(path.posix.basename(f)) ?? []), f]);
	const listed = [...byName.values()].slice(0, NAME_CAP).map((copies) => copies.length > 1 ? `${copies[0]} (also in ${copies.length - 1} other folder${copies.length > 2 ? "s" : ""})` : copies[0]!);
	const more = byName.size > NAME_CAP ? `, ... (${byName.size - NAME_CAP} more names)` : "";
	return `Files under ${dir} whose names match ${re.source}: ${listed.join(", ")}${more}${limit ? ` (${limit}; there may be more)` : ""}.`;
}

/**
 * Daily H2/H5 (RFSoC board t01): after a named path has no match, the folder closest to it (longest shared path, never the
 * project root) whose files match, by name and count only. Its text is not shown: the named path stays the scope until
 * the model searches that folder itself (Codex CR-05). One project scan, capped at WIDEN_MS; empty if nothing is close.
 */
async function nearestWithMatches(base: string, args: Record<string, unknown>, ctx: Parameters<ToolSpec["run"]>[1]): Promise<string> {
	const named = base.replace(/\\/g, "/").split("/");
	const wider = await searchCode.run({ ...args, path: "", __widened: "1", __unquoted: "1", __count: "1", __maxMs: String(WIDEN_MS) }, ctx);
	if (!wider.ok || wider.text.startsWith("No matches")) return "";
	const inBase = (file: string) => file === base || file.startsWith(`${base}/`);
	const files = wider.text.split("\n").map((line) => HIT_LINE.exec(line)?.[1]).filter((file): file is string => file !== undefined && !inBase(file));
	const shared = (file: string) => { const parts = file.split("/").slice(0, -1); let n = 0; while (n < parts.length && n < named.length - 1 && parts[n] === named[n]) n++; return n; };
	const depth = Math.max(0, ...files.map(shared));
	if (depth === 0) return "";
	const dir = named.slice(0, depth).join("/");
	const mine = files.filter((file) => file.startsWith(`${dir}/`));
	const more = /more matches not shown/.test(wider.text) ? "+" : "";
	const checked = /^(\d+) files searched/m.exec(wider.text)?.[1];
	const counts = new Map<string, number>();
	for (const file of mine) counts.set(file, (counts.get(file) ?? 0) + 1);
	const listed = [...counts].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0])).slice(0, 5).map(([file, n]) => `${file} ${n}`).join(", ");
	return `The nearest enclosing folder with matches is ${dir}: ${mine.length}${more} matches in ${counts.size}${more} files (${listed}${counts.size > 5 ? ", ..." : ""}). Search with path: ${dir} to see them.${checked ? ` (checked ${checked} files in the project)` : ""}`;
}

/**
 * Daily H7 (RFSoC board t07): a Zynq fabric clock's nets and its frequency live far apart. When the pattern names pl_clkN
 * (Zynq UltraScale+) or FCLK_CLKn (Zynq-7000), the line of the same files that sets its frequency, unless a hit has it.
 */
async function fabricClockLines(pattern: string, hits: readonly string[], workspace: string): Promise<string[]> {
	const clocks = [...pattern.matchAll(/(pl_clk|FCLK_CLK)(\d)/gi)].map((m) => ({ name: `${m[1]}${m[2]}`, setting: /^pl/i.test(m[1]!) ? `PSU__CRL_APB__PL${m[2]}_REF_CTRL__FREQMHZ` : `PCW_FPGA${m[2]}_PERIPHERAL_FREQMHZ` }));
	const files = [...new Set(hits.map((hit) => HIT_LINE.exec(hit)?.[1]).filter((file): file is string => file !== undefined))];
	const out: string[] = [];
	for (const clock of new Map(clocks.map((c) => [c.setting, c])).values()) {
		const setting = new RegExp(`\\b${clock.setting}\\b`);
		if (hits.some((hit) => setting.test(hit))) continue;
		for (const file of files) {
			const lines = await fs.readFile(path.join(workspace, file), "utf8").then((text) => text.split(/\r?\n/), () => []);
			const at = lines.findIndex((line) => setting.test(line));
			if (at === -1) continue;
			out.push(`Related: ${file}:${at + 1}: ${lines[at]!.trim().slice(0, MAX_LINE)} (sets the frequency of ${clock.name})`);
			break;
		}
	}
	return out;
}
