import { readdir, readFile, stat } from "node:fs/promises";
import { blankAttributes } from "./verilog-attributes.ts";
import path from "node:path";
import { CHARS_PER_TOKEN } from "./context.ts";
import { GENERATED_DIR } from "./tools/paths.ts";
import type { ToolSpec } from "./types.ts";

export const MAX_REPO_MAP_TOKENS = 1500;
const MAX_REPO_MAP_CHARS = MAX_REPO_MAP_TOKENS * CHARS_PER_TOKEN;
const MAX_FILE_BYTES = 512 * 1024;
const MAX_WALK_FILES = 5000;
const MAX_MAP_LINE_CHARS = 200;

const SKIPPED_DIRS = new Set(["node_modules", ".git", "runs", "dist", ".Xil", "__pycache__", ".build"]);

function isSkippedDir(name: string): boolean {
	return SKIPPED_DIRS.has(name) || GENERATED_DIR.test(name);
}

const VERILOG_KEYWORDS = new Set([
	"module", "endmodule", "if", "else", "for", "while", "case", "casex", "casez", "endcase",
	"always", "always_ff", "always_comb", "always_latch", "initial", "final", "begin", "end",
	"function", "endfunction", "task", "endtask", "generate", "endgenerate", "return",
	"assert", "cover", "assume", "wait", "fork", "join", "join_any", "join_none",
	"repeat", "forever", "disable", "assign", "deassign", "force", "release",
	"wire", "reg", "logic", "bit", "byte", "shortint", "int", "longint", "integer", "real",
	"input", "output", "inout", "ref", "parameter", "localparam", "typedef", "struct", "enum",
	"union", "import", "export", "package", "endpackage", "interface", "endinterface",
	"class", "endclass", "covergroup", "endgroup", "property", "endproperty",
	"sequence", "endsequence", "specify", "endspecify", "primitive", "endprimitive", "table",
	"posedge", "negedge", "or", "and", "not", "nand", "nor", "xor", "xnor", "buf", "notif0", "notif1",
]);

function stripVerilogComments(source: string): string {
	return blankAttributes(source).replace(/\/\*[\s\S]*?\*\//g, " ").replace(/\/\/[^\n]*/g, "").replace(/"(?:\\.|[^"\\])*"/g, '""');
}

export function parseVerilogPorts(portList: string): string[] {
	const ports: string[] = [];
	let depth = 0;
	let current = "";
	for (const ch of portList) {
		if (ch === "(" || ch === "[") depth++;
		else if (ch === ")" || ch === "]") depth = Math.max(0, depth - 1);
		else if (ch === "," && depth === 0) {
			const name = current.replace(/=[\s\S]*$/, "").trim().match(/([A-Za-z_]\w*)\s*$/)?.[1];
			if (name) ports.push(name);
			current = "";
			continue;
		}
		current += ch;
	}
	const last = current.replace(/=[\s\S]*$/, "").trim().match(/([A-Za-z_]\w*)\s*$/)?.[1];
	if (last) ports.push(last);
	return ports;
}

function summarizeVerilog(source: string): string {
	const clean = stripVerilogComments(source);
	const parts: string[] = [];
	const modRe = /\bmodule\s+([A-Za-z_]\w*)\s*(?:#\s*\([^;]*?\))?\s*(?:\(([\s\S]*?)\))?\s*;([\s\S]*?)\bendmodule\b/g;
	let m: RegExpExecArray | null;
	while ((m = modRe.exec(clean)) !== null) {
		const name = m[1]!;
		const ports = m[2] ? parseVerilogPorts(m[2]) : [];
		const body = m[3] ?? "";
		const insts = new Set<string>();
		const instRe = /(?:^|[;})\s])\s*([A-Za-z_]\w*)\s*(?:#\s*\([^;{}]*?\))?\s+[A-Za-z_]\w*\s*\(/g;
		let im: RegExpExecArray | null;
		while ((im = instRe.exec(body)) !== null) {
			const modName = im[1]!;
			if (!VERILOG_KEYWORDS.has(modName)) insts.add(modName);
		}
		const sig = `${name}(${ports.join(", ")})`;
		parts.push(insts.size > 0 ? `${sig} -> ${[...insts].join(", ")}` : sig);
	}
	return parts.join("; ");
}

function extractBalancedParen(text: string, openIndex: number): { inner: string; endIndex: number } | null {
	let depth = 0;
	for (let i = openIndex; i < text.length; i++) {
		if (text[i] === "(") depth++;
		else if (text[i] === ")") {
			depth--;
			if (depth === 0) return { inner: text.slice(openIndex + 1, i), endIndex: i };
		}
	}
	return null;
}

function summarizeVhdl(source: string): string {
	const clean = source.replace(/--[^\n]*/g, "");
	const parts: string[] = [];
	const entRe = /\bentity\s+([A-Za-z_]\w*)\s+is\b([\s\S]*?)\bend\s+(?:entity\s+)?(?:\1\s*)?;/gi;
	let m: RegExpExecArray | null;
	while ((m = entRe.exec(clean)) !== null) {
		const name = m[1]!;
		const body = m[2] ?? "";
		const portMatch = /\bport\s*\(/i.exec(body);
		const ports: string[] = [];
		if (portMatch) {
			const openIdx = portMatch.index + portMatch[0].length - 1;
			const block = extractBalancedParen(body, openIdx);
			if (block) {
				for (const decl of block.inner.split(";")) {
					const colon = decl.indexOf(":");
					if (colon < 0) continue;
					for (const item of decl.slice(0, colon).split(",")) {
						const id = item.trim();
						if (/^[A-Za-z_]\w*$/.test(id)) ports.push(id);
					}
				}
			}
		}
		parts.push(`${name}(${ports.join(", ")})`);
	}
	return parts.join("; ");
}

function summarizeTcl(source: string): string {
	const lines = source.split(/\r?\n/);
	let comment = "";
	for (const raw of lines) {
		const t = raw.trim();
		if (!t) continue;
		if (t.startsWith("#")) {
			const text = t.replace(/^#+\s*/, "").trim();
			if (text) { comment = text.slice(0, 80); break; }
		} else break;
	}
	const procs: string[] = [];
	const procRe = /^\s*proc\s+([A-Za-z0-9_:.-]+)/gm;
	let m: RegExpExecArray | null;
	while ((m = procRe.exec(source)) !== null) {
		procs.push(m[1]!);
	}
	const items: string[] = [];
	if (comment) items.push(comment);
	if (procs.length > 0) items.push(`procs: ${procs.join(", ")}`);
	return items.join(" | ");
}

const C_KEYWORDS = new Set(["if", "for", "while", "switch", "catch", "else", "return", "sizeof", "typeof"]);

function summarizeC(source: string): string {
	const clean = source.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/\/\/[^\n]*/g, "").replace(/"(?:\\.|[^"\\])*"/g, '""');
	const fns = new Set<string>();
	const fnRe = /(?:^|\n)\s*(?:[\w:*&<>~]+\s+)+([A-Za-z_~]\w*)\s*\([^;{}]*\)\s*(?:const\s*)?\{/g;
	let m: RegExpExecArray | null;
	while ((m = fnRe.exec(clean)) !== null) {
		const name = m[1]!;
		if (!C_KEYWORDS.has(name)) fns.add(name);
	}
	return [...fns].join(", ");
}

function summarizePython(source: string): string {
	const items: string[] = [];
	const pyRe = /^\s*(?:(class)\s+([A-Za-z_]\w*)|(?:async\s+)?(def)\s+([A-Za-z_]\w*)\s*\()/gm;
	let m: RegExpExecArray | null;
	while ((m = pyRe.exec(source)) !== null) {
		if (m[1]) items.push(`class ${m[2]!}`);
		else if (m[3]) items.push(m[4]!);
	}
	return items.join(", ");
}

function summarizeByExt(relPath: string, source: string): string {
	const ext = path.extname(relPath).toLowerCase();
	if (ext === ".v" || ext === ".sv" || ext === ".vh" || ext === ".svh") return summarizeVerilog(source);
	if (ext === ".vhd" || ext === ".vhdl") return summarizeVhdl(source);
	if (ext === ".tcl") return summarizeTcl(source);
	if ([".c", ".cc", ".cpp", ".cxx", ".h", ".hh", ".hpp", ".cu", ".cuh"].includes(ext)) return summarizeC(source);
	if (ext === ".py") return summarizePython(source);
	return "";
}

export interface RepoMapEntry {
	path: string;
	summary: string;
}

export interface RepoMapResult {
	text: string;
	entries: RepoMapEntry[];
	totalFiles: number;
	shownFiles: number;
}

interface CachedFile {
	mtimeMs: number;
	summary: string;
}

const fileCache = new Map<string, Map<string, CachedFile>>();

export function clearRepoMapCache(folder?: string): void {
	if (folder) fileCache.delete(path.resolve(folder));
	else fileCache.clear();
}

const SUMMARY_EXTS = new Set([".v", ".sv", ".vh", ".svh", ".vhd", ".vhdl", ".tcl", ".c", ".cc", ".cpp", ".cxx", ".h", ".hh", ".hpp", ".cu", ".cuh", ".py"]);
const MAX_USE_SITES_PER_FILE = 3;
const MAX_USE_SITE_CHARS = 100;

async function readTextIfSmall(filePath: string): Promise<string | undefined> {
	try {
		const info = await stat(filePath);
		if (info.size > MAX_FILE_BYTES) return undefined;
		const bytes = await readFile(filePath);
		if (bytes.includes(0)) return undefined;
		return bytes.toString("utf8");
	} catch {
		return undefined;
	}
}

function findUseSites(source: string, queryLower: string): string[] {
	const hits: string[] = [];
	const lines = source.split(/\r?\n/);
	for (let i = 0; i < lines.length && hits.length < MAX_USE_SITES_PER_FILE; i++) {
		const raw = lines[i]!;
		if (!raw.toLowerCase().includes(queryLower)) continue;
		const trimmed = raw.trim();
		if (!trimmed) continue;
		const clipped = trimmed.length > MAX_USE_SITE_CHARS ? `${trimmed.slice(0, MAX_USE_SITE_CHARS - 1)}…` : trimmed;
		hits.push(`  L${i + 1}: ${clipped}`);
	}
	return hits;
}

const EXAMPLE_OR_BENCH = /(?:^|\/)(?:example_designs?|examples?|tb|tbs|tests?|sim|verif(?:ication)?)\/|(?:^|\/)(?:tb_[^/]*|[^/]*_tb\.[^/]+|[^/]*testbench[^/]*)$/i;
const AUTHORED = /\.(?:sv|svh|v|vh|vhd|vhdl|xdc|sdc|tcl|py|c|cc|cpp|h|hpp)$/i;
/**
 * Default map order when the map is longer than its budget (live RFSoC-PYNQ root, 2026-12-21: alphabetical order showed
 * only one IP's example designs). 0: the root README and Vivado project and block design files; 1: authored sources;
 * 2: everything else; 3: example designs and testbenches. Ties stay alphabetical.
 */
function mapRole(rel: string): number {
	if (EXAMPLE_OR_BENCH.test(rel)) return 3;
	if (/^readme(?:\.[a-z]+)?$/i.test(rel) || /\.(?:xpr|bd)$/i.test(rel)) return 0;
	return AUTHORED.test(rel) ? 1 : 2;
}

export async function buildRepoMap(folder: string, options: { recentFiles?: readonly string[]; query?: string } = {}): Promise<RepoMapResult> {
	const root = path.resolve(folder);
	let cache = fileCache.get(root);
	if (!cache) {
		cache = new Map();
		fileCache.set(root, cache);
	}

	const discovered: { rel: string; mtimeMs: number }[] = [];
	async function walk(relative: string, depth: number): Promise<void> {
		if (depth >= 10 || discovered.length >= MAX_WALK_FILES) return;
		const entries = (await readdir(path.join(root, relative), { withFileTypes: true }).catch(() => []))
			.filter((entry) => !entry.isSymbolicLink() && (entry.isDirectory() ? !isSkippedDir(entry.name) : entry.isFile()))
			.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
		for (const entry of entries) {
			if (discovered.length >= MAX_WALK_FILES) break;
			const rel = relative ? `${relative}/${entry.name}` : entry.name;
			if (entry.isDirectory()) {
				await walk(rel, depth + 1);
				continue;
			}
			const info = await stat(path.join(root, rel)).catch(() => null);
			if (!info || !info.isFile()) continue;
			discovered.push({ rel, mtimeMs: info.mtimeMs });
		}
	}
	await walk("", 0);

	const activeSet = new Set(discovered.map((d) => d.rel));
	for (const oldKey of cache.keys()) {
		if (!activeSet.has(oldKey)) cache.delete(oldKey);
	}

	const recentOrder = new Map<string, number>();
	(options.recentFiles ?? []).forEach((file, idx) => {
		const norm = file.replace(/\\/g, "/");
		if (!recentOrder.has(norm)) recentOrder.set(norm, idx);
	});

	const query = (options.query ?? "").trim().toLowerCase();

	const compareDefault = (a: { rel: string }, b: { rel: string }) => {
		const ra = recentOrder.get(a.rel);
		const rb = recentOrder.get(b.rel);
		if (ra !== undefined && rb !== undefined) return ra - rb;
		if (ra !== undefined) return -1;
		if (rb !== undefined) return 1;
		const roleA = mapRole(a.rel), roleB = mapRole(b.rel);
		if (roleA !== roleB) return roleA - roleB;
		return a.rel.localeCompare(b.rel, undefined, { sensitivity: "base" });
	};

	const getCachedSummary = async (item: { rel: string; mtimeMs: number }, needText: boolean): Promise<{ summary: string; text?: string }> => {
		let cached = cache.get(item.rel);
		let text: string | undefined;
		const ext = path.extname(item.rel).toLowerCase();
		if (!cached || cached.mtimeMs !== item.mtimeMs) {
			let summary = "";
			if (SUMMARY_EXTS.has(ext) || needText) {
				text = await readTextIfSmall(path.join(root, item.rel));
				if (text !== undefined && SUMMARY_EXTS.has(ext)) summary = summarizeByExt(item.rel, text);
			}
			cached = { mtimeMs: item.mtimeMs, summary };
			cache.set(item.rel, cached);
		} else if (needText) {
			text = await readTextIfSmall(path.join(root, item.rel));
		}
		return { summary: cached.summary, text };
	};

	const useSitesByRel = new Map<string, string[]>();
	if (query) {
		const scoreByRel = new Map<string, number>();
		for (const item of discovered) {
			const { summary, text } = await getCachedSummary(item, true);
			const pathMatch = item.rel.toLowerCase().includes(query);
			const declMatch = summary.toLowerCase().includes(query);
			const sites = text !== undefined ? findUseSites(text, query) : [];
			if (sites.length > 0) useSitesByRel.set(item.rel, sites);
			// Rank: 0 = path+decl, 1 = path, 2 = decl, 3 = use site only, 4 = other
			const score = pathMatch && declMatch ? 0 : pathMatch ? 1 : declMatch ? 2 : sites.length > 0 ? 3 : 4;
			scoreByRel.set(item.rel, score);
		}
		discovered.sort((a, b) => {
			const sa = scoreByRel.get(a.rel)!;
			const sb = scoreByRel.get(b.rel)!;
			if (sa !== sb) return sa - sb;
			return compareDefault(a, b);
		});
	} else {
		discovered.sort(compareDefault);
	}

	const entries: RepoMapEntry[] = [];
	const lines: string[] = [];
	let usedChars = 0;
	const reserveFooter = "\n… 99999 more files".length;

	for (let i = 0; i < discovered.length; i++) {
		const item = discovered[i]!;
		const { summary } = await getCachedSummary(item, false);
		// One wide port list must not fill the map (live: a 90-port AXI IP took three quarters of it); the entry keeps it all.
		const full = summary ? `${item.rel}: ${summary}` : item.rel;
		const line = full.length > MAX_MAP_LINE_CHARS ? `${full.slice(0, MAX_MAP_LINE_CHARS - 1)}…` : full;
		const addedChars = (lines.length > 0 ? 1 : 0) + line.length;
		const remainingAfter = discovered.length - (i + 1);
		const needsFooter = remainingAfter > 0 ? reserveFooter : 0;
		if (usedChars + addedChars + needsFooter > MAX_REPO_MAP_CHARS && lines.length > 0) {
			const remaining = discovered.length - i;
			lines.push(`… ${remaining} more files`);
			break;
		}
		lines.push(line);
		entries.push({ path: item.rel, summary });
		usedChars += addedChars;

		const sites = useSitesByRel.get(item.rel);
		if (sites) {
			for (const siteLine of sites) {
				const siteChars = 1 + siteLine.length;
				if (usedChars + siteChars + needsFooter > MAX_REPO_MAP_CHARS) break;
				lines.push(siteLine);
				usedChars += siteChars;
			}
		}
	}

	return {
		text: lines.join("\n"),
		entries,
		totalFiles: discovered.length,
		shownFiles: entries.length,
	};
}

export function createRepoMapTool(getRecentFiles: () => readonly string[]): ToolSpec {
	return {
		name: "repo_map",
		summary: "Show a compact map of project files, modules, ports, and functions.",
		args: [
			{ name: "query", required: false, type: "string", help: "Optional symbol or filename to rank matching files and show use sites." },
		],
		async run(args, ctx) {
			const query = typeof args.query === "string" ? args.query : undefined;
			const map = await buildRepoMap(ctx.workspace, { recentFiles: getRecentFiles(), query });
			return { ok: true, text: map.text || "(empty folder)" };
		},
	};
}
