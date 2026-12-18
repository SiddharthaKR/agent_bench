import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { ToolSpec } from "../types.ts";
import { resolveInWorkspace } from "./paths.ts";
import { ripgrepCandidates, ripgrepNeedle } from "./ripgrep.ts";

const MAX_MATCHES = 50;
const MAX_FILE_BYTES = 1024 * 1024;
/** A file named as path (a timing report, a run log) may be larger. */
const MAX_NAMED_FILE_BYTES = 64 * 1024 * 1024;
const MAX_FILES = 5000;
const MAX_MS = 10_000;
const MAX_LINE = 200;
const SKIP_DIRS = new Set([".git", "node_modules", "dist", "build", ".build", ".xil"]);
/** Vivado's generated run, cache and simulation folders, as trace_drivers leaves them out. Searched when named as path. */
const GENERATED_DIR = /\.(runs|cache|sim)$/i;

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

function patternRegex(pattern: string, ignoreCase: boolean, literal: boolean): RegExp {
	if (literal) return new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), ignoreCase ? "i" : "");
	try { return new RegExp(pattern, ignoreCase ? "i" : ""); } catch { return new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), ignoreCase ? "i" : ""); }
}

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
		const re = patternRegex(pattern, truthy(args.ignore_case), truthy(args.literal));
		const glob = String(args.glob ?? "").trim();
		const globRe = glob ? globRegex(glob) : undefined;
		const wholePath = glob.includes("/");

		let rootStat;
		try { rootStat = await fs.stat(root); } catch { return { ok: false, text: `Not found: ${base || "."}` }; }

		const hits: string[] = [];
		let total = 0;
		let files = 0;
		let stopped = "";
		const large: string[] = [];
		const deadline = Date.now() + MAX_MS;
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
				if (Date.now() > deadline) { stopped = `stopped after ${MAX_MS / 1000} s`; return; }
				const childRel = rel ? `${rel}/${entry.name}` : entry.name;
				if (entry.isDirectory()) {
					if (!SKIP_DIRS.has(entry.name.toLowerCase()) && !GENERATED_DIR.test(entry.name)) await walk(path.join(abs, entry.name), childRel);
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
			if (Date.now() > deadline) { stopped = `stopped after ${MAX_MS / 1000} s`; break; }
			await scan(file.abs, file.rel, file.named);
		}

		const note = stopped ? ` (search ${stopped}; narrow the path)` : "";
		// A skipped file is never reported as having no match.
		const limit = rootStat.isDirectory() ? "1 MB" : "64 MB";
		const skipped = large.length ? `${large.length} file${large.length === 1 ? "" : "s"} over ${limit} ${large.length === 1 ? "was" : "were"} not searched (${large.slice(0, 5).join(", ")}${large.length > 5 ? ", ..." : ""})${rootStat.isDirectory() ? "; name it as path to search it" : ""}` : "";
		if (total === 0) return { ok: true, text: `No matches for ${pattern} in ${files} files searched${note}${skipped ? `; ${skipped}` : ""}.` };
		const out = [...hits];
		if (total > hits.length) out.push(`${total - hits.length}${stopped ? "+" : ""} more matches not shown; narrow the pattern or path${note}`);
		else if (stopped) out.push(note.trim());
		if (skipped) out.push(`${skipped}.`);
		return { ok: true, text: out.join("\n") };
	},
};
