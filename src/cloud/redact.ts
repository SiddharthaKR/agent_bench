import { readdir, readFile } from "node:fs/promises";
import { blankAttributes } from "../verilog-attributes.ts";
import path from "node:path";
import { isIPv6 } from "node:net";
import type { HostConfig } from "../config.ts";
import { parseVerilogPorts } from "../repo-map.ts";
import { normalizeRedactionConfig, type CloudConfig } from "../shared/cloud.ts";

export interface RedactionTerms {
	modules: string[];
	signals: string[];
	hosts: string[];
	folders: string[];
	files?: string[];
	vhdlModules?: string[];
	vhdlSignals?: string[];
}

export interface RedactResult {
	redacted: string;
	/** Maps placeholder (e.g. "MOD_1") back to original text. */
	mapping: Record<string, string>;
}

const SKIPPED_DIRS = new Set(["node_modules", ".git", ".agentbench", "runs", "dist", ".Xil", "__pycache__", ".build"]);

const RTL_KEYWORDS = new Set([
	"module", "endmodule", "entity", "architecture", "port", "signal", "variable", "constant",
	"input", "output", "inout", "ref", "wire", "reg", "logic", "bit", "byte", "int", "integer",
	"real", "signed", "unsigned", "parameter", "localparam", "std_logic", "std_logic_vector",
	"in", "out", "buffer", "begin", "end", "is", "of", "downto", "to", "generate", "endgenerate",
]);

function isSkippedDir(name: string): boolean {
	return SKIPPED_DIRS.has(name) || /\.(cache|runs|sim)$/i.test(name);
}

function stripVerilogComments(source: string): string {
	return blankAttributes(source).replace(/\/\*[\s\S]*?\*\//g, " ").replace(/\/\/[^\n]*/g, "").replace(/"(?:\\.|[^"\\])*"/g, '""');
}

function addIdentifier(set: Set<string>, name: string): void {
	const trimmed = name.trim();
	if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(trimmed)) return;
	if (RTL_KEYWORDS.has(trimmed.toLowerCase())) return;
	set.add(trimmed);
}

function extractVerilogTerms(source: string, modules: Set<string>, signals: Set<string>): void {
	const clean = stripVerilogComments(source);
	const modRe = /\bmodule\s+([A-Za-z_]\w*)\s*(?:#\s*\([^;]*?\))?\s*(?:\(([\s\S]*?)\))?\s*;/g;
	let m: RegExpExecArray | null;
	while ((m = modRe.exec(clean)) !== null) {
		if (m[1]) addIdentifier(modules, m[1]);
		if (m[2]) {
			for (const port of parseVerilogPorts(m[2])) addIdentifier(signals, port);
		}
	}
	const declRe = /\b(?:wire|reg|logic|bit|input|output|inout|localparam|parameter)\b(?:\s+(?:signed|unsigned))?(?:\s*\[[^\]]+\])?\s+([^;]+);/g;
	while ((m = declRe.exec(clean)) !== null) {
		const list = m[1] ?? "";
		for (const part of list.split(",")) {
			const name = part.replace(/=[\s\S]*$/, "").replace(/\[[^\]]*\]\s*$/, "").trim().match(/([A-Za-z_]\w*)\s*$/)?.[1];
			if (name) addIdentifier(signals, name);
		}
	}
}

function extractVhdlTerms(source: string, modules: Set<string>, signals: Set<string>): void {
	const clean = source.replace(/--[^\n]*/g, "");
	const entRe = /\bentity\s+([A-Za-z_]\w*)\s+is\b/gi;
	let m: RegExpExecArray | null;
	while ((m = entRe.exec(clean)) !== null) {
		if (m[1]) addIdentifier(modules, m[1]);
	}
	const portRe = /(?:\bport\s*\(|;)\s*([a-z_]\w*(?:\s*,\s*[a-z_]\w*)*)\s*:\s*(?:inout|in|out|buffer|linkage)\b/gi;
	while ((m = portRe.exec(clean)) !== null) {
		for (const item of m[1]!.split(",")) addIdentifier(signals, item);
	}
	const sigRe = /\bsignal\s+([^:;]+):/gi;
	while ((m = sigRe.exec(clean)) !== null) {
		for (const item of (m[1] ?? "").split(",")) addIdentifier(signals, item);
	}
}

export async function collectRedactionTerms(
	workspace: string,
	hosts?: Record<string, HostConfig>,
): Promise<RedactionTerms> {
	const modules = new Set<string>();
	const signals = new Set<string>();
	const folders = new Set<string>();
	const files = new Set<string>();
	const vhdlModules = new Set<string>();
	const vhdlSignals = new Set<string>();
	const hostSet = new Set<string>();

	const wsName = path.basename(path.resolve(workspace));
	if (wsName.length >= 2) folders.add(wsName);

	for (const [name, cfg] of Object.entries(hosts ?? {})) {
		if (name.trim()) hostSet.add(name.trim());
		const ssh = cfg?.ssh?.trim();
		if (ssh) {
			const at = ssh.indexOf("@");
			const target = (at >= 0 ? ssh.slice(at + 1) : ssh).split(":")[0]?.trim();
			if (target) hostSet.add(target);
		}
	}

	async function walk(dir: string): Promise<void> {
		const entries = await readdir(dir, { withFileTypes: true });
		for (const entry of entries) {
			const full = path.join(dir, entry.name);
			if (entry.isDirectory()) {
				if (isSkippedDir(entry.name) || entry.name.startsWith(".")) continue;
				if (entry.name.length >= 2) folders.add(entry.name);
				await walk(full);
				continue;
			}
			if (!entry.isFile()) continue;
			files.add(entry.name);
			const ext = path.extname(entry.name).toLowerCase();
			if (![".v", ".sv", ".vh", ".svh", ".vhd", ".vhdl"].includes(ext)) continue;
			const text = await readFile(full, "utf8");
			if (ext === ".vhd" || ext === ".vhdl") extractVhdlTerms(text, vhdlModules, vhdlSignals);
			else extractVerilogTerms(text, modules, signals);
		}
	}

	await walk(workspace);
	return {
		modules: [...modules],
		signals: [...signals],
		hosts: [...hostSet],
		folders: [...folders],
		files: [...files],
		vhdlModules: [...vhdlModules],
		vhdlSignals: [...vhdlSignals],
	};
}

function escapeRegex(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

interface CandidateSpan {
	start: number;
	end: number;
	prefix: "MOD" | "SIG" | "ADDR" | "HOST" | "PATH" | "PART" | "WORD";
	priority: number;
	text: string;
}

function collectRegexSpans(
	text: string,
	re: RegExp,
	prefix: CandidateSpan["prefix"],
	priority: number,
	spans: CandidateSpan[],
): void {
	re.lastIndex = 0;
	let m: RegExpExecArray | null;
	while ((m = re.exec(text)) !== null) {
		if (!m[0]) break;
		spans.push({ start: m.index, end: m.index + m[0].length, prefix, priority, text: m[0] });
	}
}

function collectTermSpans(
	text: string,
	terms: readonly string[],
	prefix: CandidateSpan["prefix"],
	priority: number,
	caseInsensitive: boolean,
	spans: CandidateSpan[],
): void {
	const sorted = [...terms].filter((t) => t.trim().length > 0).sort((a, b) => b.length - a.length);
	for (const term of sorted) {
		const isWord = /^[A-Za-z0-9_]+$/.test(term);
		const pattern = isWord ? `\\b${escapeRegex(term)}\\b` : escapeRegex(term);
		const re = new RegExp(pattern, caseInsensitive ? "gi" : "g");
		collectRegexSpans(text, re, prefix, priority, spans);
	}
}

const PATH_RE = /(?:[A-Za-z]:[\\/]|\\\\|~?\/|(?:\.\.?|[\w.-]+)[\\/])[\w./\\-]*[\w/\\-]/g;
const QUOTED_PATH_RE = /(?<=["'`])(?:[A-Za-z]:[\\/]|\\\\|~?\/|[\w .-]+[\\/])[^"'`\r\n]+(?=["'`])/g;
const DNS_RE = /\b(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,63}\b/gi;
const IPV6_RE = /(?<![\w:])(?:[a-f\d]*:){2,}[a-f\d:]*(?:\.\d+){0,3}(?:%[\w.-]+)?(?![\w:])/gi;
const ADDR_RE = /\b0x[0-9a-fA-F][0-9a-fA-F_]*\b/g;
const IPV4_RE = /\b(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}\b/g;
const FPGA_PART_RE = /\b(?:xc(?:7[asvk]|zu|ku|vu|au|su|ve|vm|vp|vc)[a-z0-9_-]{3,}|ep[1-4][a-z0-9_-]{4,}|5c[sg][a-z0-9_-]{4,}|10[acms][a-z0-9_-]{4,}|ice40[a-z0-9_-]{2,}|lfe[35][a-z0-9_-]{3,})\b/gi;

export function redactMessage(
	text: string,
	terms: RedactionTerms,
	rawConfig?: CloudConfig["redaction"],
): RedactResult {
	const config = normalizeRedactionConfig(rawConfig);
	const spans: CandidateSpan[] = [];

	if (config.kinds.paths) {
		collectRegexSpans(text, QUOTED_PATH_RE, "PATH", 0, spans);
		collectRegexSpans(text, PATH_RE, "PATH", 1, spans);
		collectTermSpans(text, terms.files ?? [], "PATH", 1, false, spans);
		collectTermSpans(text, terms.folders, "PATH", 2, false, spans);
	}
	if (config.kinds.hosts) {
		for (const match of text.matchAll(IPV6_RE)) {
			if (isIPv6(match[0])) spans.push({ start: match.index, end: match.index + match[0].length, prefix: "HOST", priority: 1, text: match[0] });
		}
		const fileNames = new Set(terms.files?.map((name) => name.toLowerCase()));
		for (const match of text.matchAll(DNS_RE)) {
			if (fileNames.has(match[0].toLowerCase()) || /\.(?:svh?|vh?|vhdl?|xdc|tcl|json|md|txt|log)$/i.test(match[0])) continue;
			spans.push({ start: match.index, end: match.index + match[0].length, prefix: "HOST", priority: 2, text: match[0] });
		}
		collectRegexSpans(text, IPV4_RE, "HOST", 1, spans);
		collectTermSpans(text, terms.hosts, "HOST", 2, true, spans);
	}
	if (config.kinds.addresses) {
		collectRegexSpans(text, ADDR_RE, "ADDR", 3, spans);
	}
	if (config.kinds.parts) {
		collectRegexSpans(text, FPGA_PART_RE, "PART", 4, spans);
	}
	if (config.kinds.words && config.words.length > 0) {
		collectTermSpans(text, config.words, "WORD", 5, true, spans);
	}
	if (config.kinds.modules) {
		collectTermSpans(text, terms.vhdlModules ?? [], "MOD", 6, true, spans);
		collectTermSpans(text, terms.modules, "MOD", 6, false, spans);
	}
	if (config.kinds.signals) {
		collectTermSpans(text, terms.vhdlSignals ?? [], "SIG", 7, true, spans);
		collectTermSpans(text, terms.signals, "SIG", 7, false, spans);
	}

	// Replace the union of overlapping matches so a shorter match cannot expose a suffix.
	spans.sort((a, b) => a.start - b.start || a.priority - b.priority || b.end - a.end);

	const chosen: CandidateSpan[] = [];
	for (const span of spans) {
		const previous = chosen.at(-1);
		if (previous && span.start < previous.end) {
			if (span.end > previous.end) {
				previous.end = span.end;
				previous.text = text.slice(previous.start, previous.end);
			}
		} else {
			chosen.push(span);
		}
	}

	const counters: Record<CandidateSpan["prefix"], number> = {
		MOD: 0, SIG: 0, ADDR: 0, HOST: 0, PATH: 0, PART: 0, WORD: 0,
	};
	const valueToPlaceholder = new Map<string, string>();
	const reserved = new Set(text.match(/\b(?:MOD|SIG|ADDR|HOST|PATH|PART|WORD)_\d+\b/g));
	const mapping: Record<string, string> = {};
	const kept: CandidateSpan[] = [];
	collectTermSpans(text, config.keep, "WORD", 0, true, kept);
	kept.sort((a, b) => a.start - b.start);

	let out = "";
	let pos = 0;
	for (const span of chosen.flatMap((s) => subtractKeptText(text, s, kept))) {
		out += text.slice(pos, span.start);
		const key = `${span.prefix}:${span.text}`;
		let placeholder = valueToPlaceholder.get(key);
		if (!placeholder) {
			do {
				placeholder = `${span.prefix}_${++counters[span.prefix]}`;
			} while (reserved.has(placeholder));
			valueToPlaceholder.set(key, placeholder);
			mapping[placeholder] = span.text;
		}
		out += placeholder;
		pos = span.end;
	}
	out += text.slice(pos);

	return { redacted: out, mapping };
}

function subtractKeptText(text: string, span: CandidateSpan, kept: CandidateSpan[]): CandidateSpan[] {
	const pieces: CandidateSpan[] = [];
	let start = span.start;
	for (const term of kept) {
		if (term.start >= span.end) break;
		if (term.end <= start) continue;
		let end = term.start;
		while (end > start && /[\s/\\.-]/.test(text[end - 1]!)) end--;
		if (end > start) pieces.push({ ...span, start, end, text: text.slice(start, end) });
		start = term.end;
		while (start < span.end && /[\s/\\.-]/.test(text[start]!)) start++;
	}
	if (start < span.end) pieces.push({ ...span, start, text: text.slice(start, span.end) });
	return pieces;
}

export function unredactMessage(reply: string, mapping: Record<string, string>): string {
	const keys = Object.keys(mapping);
	if (keys.length === 0) return reply;
	keys.sort((a, b) => b.length - a.length);
	const pattern = new RegExp(`\\b(?:${keys.map(escapeRegex).join("|")})\\b`, "g");
	return reply.replace(pattern, (match) => mapping[match] ?? match);
}
