import { blank } from "./hdl_check.ts";
import { isResetName } from "../factory/repair-overlap.ts";

/**
 * Text-only integrity check of one RTL edit: what did this edit take away?
 * Pure and fast; no git, no simulator. Reports only losses that cannot be a refactor:
 *  - interface changes (module, ports, parameters)
 *  - a signal that had a driver and now has none
 *  - a register that was updated outside reset and is now assigned only under reset
 *  - an assignment line that disappeared and whose target has no remaining equivalent assignment
 * Abstains (never guesses) on generate blocks, macros, several modules or an unparsable module.
 */
export interface EditIntegrity {
	findings: string[];
	text: string;
	abstained?: string;
}

interface Assign {
	name: string;
	/** Absolute offset in the blanked text. */
	pos: number;
	kind: "cont" | "reset" | "op";
}

interface Port {
	dir: string;
	range: string;
}

interface Parsed {
	text: string;
	lines: string[];
	lineStart: number[];
	moduleName: string;
	ports: Map<string, Port> | undefined;
	params: Set<string>;
	assigns: Assign[];
	instNames: Set<string>;
}

const MAX_FINDINGS = 5;
const MAX_CHARS = 600;
const MAX_REMOVED = 3;
/** A reset condition names a conventional reset token (rst, rst_n, arst_ni, sys_reset), never a substring such as burst. */
const isResetCondition = (cond: string) => (cond.match(/[A-Za-z_]\w*/g) ?? []).some(isResetName);

function matchClose(t: string, open: number): number {
	const o = t[open];
	const c = o === "(" ? ")" : o === "[" ? "]" : "}";
	let depth = 0;
	for (let i = open; i < t.length; i++) {
		if (t[i] === o) depth++;
		else if (t[i] === c && --depth === 0) return i;
	}
	return -1;
}

function skipWs(t: string, i: number): number {
	while (i < t.length && /\s/.test(t[i] ?? "")) i++;
	return i;
}

const wordAt = (t: string, i: number, w: string) => t.startsWith(w, i) && !/\w/.test(t[i + w.length] ?? "");

/** End offset (exclusive) of the statement starting at `i`; -1 when it cannot be delimited. */
function stmtEnd(t: string, start: number, depth = 0): number {
	if (depth > 40) return -1;
	const i = skipWs(t, start);
	if (i >= t.length) return -1;
	if (wordAt(t, i, "begin")) {
		let level = 0;
		const re = /\b(begin|end)\b/g;
		re.lastIndex = i;
		for (let m = re.exec(t); m; m = re.exec(t)) {
			level += m[1] === "begin" ? 1 : -1;
			if (level === 0) return m.index + 3;
		}
		return -1;
	}
	if (wordAt(t, i, "if") || wordAt(t, i, "for") || wordAt(t, i, "while")) {
		const open = t.indexOf("(", i);
		if (open < 0) return -1;
		const close = matchClose(t, open);
		if (close < 0) return -1;
		const thenEnd = stmtEnd(t, close + 1, depth + 1);
		if (thenEnd < 0) return -1;
		const j = skipWs(t, thenEnd);
		if (wordAt(t, i, "if") && wordAt(t, j, "else")) return stmtEnd(t, j + 4, depth + 1);
		return thenEnd;
	}
	if (/^(case|casez|casex)\b/.test(t.slice(i, i + 6))) {
		let level = 0;
		const re = /\b(case|casez|casex|endcase)\b/g;
		re.lastIndex = i;
		for (let m = re.exec(t); m; m = re.exec(t)) {
			level += m[1] === "endcase" ? -1 : 1;
			if (level === 0) return m.index + 7;
		}
		return -1;
	}
	const semi = t.indexOf(";", i);
	return semi < 0 ? -1 : semi + 1;
}

function splitTop(s: string): string[] {
	const out: string[] = [];
	let depth = 0;
	let cur = "";
	for (const ch of s) {
		if (ch === "(" || ch === "[" || ch === "{") depth++;
		else if (ch === ")" || ch === "]" || ch === "}") depth--;
		if (ch === "," && depth === 0) {
			out.push(cur);
			cur = "";
		} else cur += ch;
	}
	if (cur.trim()) out.push(cur);
	return out;
}

const compact = (s: string) => s.replace(/\s+/g, "");
const normLine = (s: string) => s.trim().replace(/\s+/g, " ");

function prevToken(t: string, idx: number): string {
	let j = idx - 1;
	while (j >= 0 && /\s/.test(t[j] ?? "")) j--;
	if (j < 0) return "";
	const ch = t[j] ?? "";
	if (";):".includes(ch)) return ch;
	let k = j;
	while (k >= 0 && /\w/.test(t[k] ?? "")) k--;
	return t.slice(k + 1, j + 1);
}

const STMT_PREV = new Set([";", ")", ":", "begin", "end", "else"]);
/** Target, selects (one level of nested select such as mem[wr_ptr[AW-1:0]]), operator. */
const ASSIGN_RE = /\b([A-Za-z_]\w*)((?:\s*\[(?:[^\[\];=]|\[[^\[\];=]*\])*\])*)\s*(<=|=)(?![=>])/g;

function parse(source: string): Parsed | string {
	// Directives that leave the module's structure alone are blanked (same length, so offsets hold); other macros abstain.
	const text = blank(source.replace(/\r\n?/g, "\n")).replace(/^[ \t]*`(?:timescale|default_nettype|resetall|celldefine|endcelldefine)\b[^\n]*/gm, (line) => " ".repeat(line.length));
	if (/`|\bgenerate\b|\bgenvar\b/.test(text)) return "macros or generate blocks";
	const modules = [...text.matchAll(/\bmodule\s+(\w+)/g)];
	if (modules.length !== 1) return modules.length === 0 ? "no module found" : "several modules in one file";
	const lines = text.split("\n");
	const lineStart: number[] = [];
	let off = 0;
	for (const l of lines) {
		lineStart.push(off);
		off += l.length + 1;
	}

	const modMatch = modules[0] as RegExpMatchArray;
	const moduleName = modMatch[1] ?? "";
	let cur = (modMatch.index ?? 0) + modMatch[0].length;
	const params = new Set<string>();
	let ports: Map<string, Port> | undefined;
	cur = skipWs(text, cur);
	if (text[cur] === "#") {
		const open = text.indexOf("(", cur);
		const close = open < 0 ? -1 : matchClose(text, open);
		if (close < 0) return "unparsable parameter list";
		for (const item of splitTop(text.slice(open + 1, close))) {
			const m = /(\w+)\s*(?:=|$)/.exec(item.replace(/\[[^\]]*\]/g, " "));
			if (m?.[1] && !/^(parameter|localparam)$/.test(m[1])) params.add(m[1]);
		}
		cur = skipWs(text, close + 1);
	}
	if (text[cur] === "(") {
		const close = matchClose(text, cur);
		if (close < 0) return "unparsable port list";
		const items = splitTop(text.slice(cur + 1, close));
		const first = (items[0] ?? "").trim();
		if (first && /^(input|output|inout)\b/.test(first)) {
			ports = new Map();
			let dir = "";
			// "input [7:0] a, b": b continues a's declaration and its packed range (Codex CR-11).
			let inherited = "";
			for (const item of items) {
				const s = item.replace(/=[\s\S]*$/, "").trim();
				const d = /^(input|output|inout)\b/.exec(s);
				if (d) dir = d[1] ?? "";
				const ranges = [...s.matchAll(/\[[^\]]*\]/g)].map((r) => compact(r[0]));
				// Unpacked dimensions follow the name; the packed range precedes it.
				const noRange = s.replace(/\[[^\]]*\]/g, " ").trim();
				const name = /(\w+)\s*$/.exec(noRange)?.[1];
				if (!name) return "unparsable port";
				const nameAt = s.lastIndexOf(name);
				const packed = [...s.slice(0, nameAt).matchAll(/\[[^\]]*\]/g)].map((r) => compact(r[0]));
				const range = packed.join("");
				if (d) inherited = range;
				ports.set(name, { dir, range: d || range ? range : inherited });
			}
		}
		cur = close + 1;
	}
	for (const m of text.slice(cur).matchAll(/\bparameter\b[^;]*?\b(\w+)\s*=/g)) if (m[1]) params.add(m[1]);

	const assigns: Assign[] = [];
	const push = (name: string | undefined, pos: number, kind: Assign["kind"]) => {
		if (name) assigns.push({ name, pos, kind });
	};
	for (const m of text.matchAll(/\bassign\s+([^;=]*?)=(?![=])/g)) {
		const lhs = m[1] ?? "";
		const base = lhs.replace(/\[[^\]]*\]/g, " ");
		for (const id of base.match(/[A-Za-z_]\w*/g) ?? []) push(id, (m.index ?? 0) + 7, "cont");
	}
	for (const m of text.matchAll(/\bwire\b[^;=()]*?\b(\w+)\s*=(?!=)/g)) push(m[1], m.index ?? 0, "cont");

	const instNames = new Set<string>();
	for (const m of text.matchAll(/\.\w+\s*\(\s*([A-Za-z_]\w*)/g)) if (m[1]) instNames.add(m[1]);

	for (const m of text.matchAll(/\balways(?:_ff|_comb|_latch)?\b/g)) {
		const start = m.index ?? 0;
		let i = skipWs(text, start + m[0].length);
		let clocked = false;
		if (text[i] === "@") {
			i = skipWs(text, i + 1);
			if (text[i] === "(") {
				const close = matchClose(text, i);
				if (close < 0) return "unparsable always block";
				clocked = /\b(posedge|negedge)\b/.test(text.slice(i, close));
				i = close + 1;
			} else if (text[i] === "*") i++;
		}
		const end = stmtEnd(text, i);
		if (end < 0) return "unparsable always block";
		let reset: [number, number] | undefined;
		if (clocked) {
			let b = skipWs(text, i);
			if (wordAt(text, b, "begin")) {
				b = skipWs(text, b + 5);
				const label = /^:\s*\w+/.exec(text.slice(b, b + 80));
				if (label) b = skipWs(text, b + label[0].length);
			}
			if (wordAt(text, b, "if")) {
				const open = text.indexOf("(", b);
				const close = open < 0 ? -1 : matchClose(text, open);
				const cond = close < 0 ? "" : text.slice(open + 1, close);
				if (close > 0 && isResetCondition(cond)) {
					const thenEnd = stmtEnd(text, close + 1);
					if (thenEnd < 0) return "unparsable reset branch";
					const negated = /^\s*[!~]/.test(cond) || /==\s*(1'b0|0)\b/.test(cond);
					if (!negated) reset = [close + 1, thenEnd];
					else {
						const j = skipWs(text, thenEnd);
						if (wordAt(text, j, "else")) {
							const elseEnd = stmtEnd(text, j + 4);
							if (elseEnd < 0) return "unparsable reset branch";
							reset = [j + 4, elseEnd];
						}
					}
				}
			}
		}
		const body = text.slice(i, end);
		ASSIGN_RE.lastIndex = 0;
		for (let a = ASSIGN_RE.exec(body); a; a = ASSIGN_RE.exec(body)) {
			const abs = i + a.index;
			if (abs !== skipWs(text, i) && !STMT_PREV.has(prevToken(text, abs))) continue;
			const inReset = reset !== undefined && abs >= reset[0] && abs < reset[1];
			push(a[1], abs, inReset ? "reset" : "op");
		}
	}
	return { text, lines, lineStart, moduleName, ports, params, assigns, instNames };
}

function lineOf(p: Parsed, pos: number): number {
	let lo = 0;
	let hi = p.lineStart.length - 1;
	while (lo < hi) {
		const mid = (lo + hi + 1) >> 1;
		if ((p.lineStart[mid] ?? 0) <= pos) lo = mid;
		else hi = mid - 1;
	}
	return lo + 1;
}

const count = (text: string, name: string) => (text.match(new RegExp(`\\b${name}\\b`, "g")) ?? []).length;

export function editIntegrity(input: { path: string; before: string | undefined; after: string }): EditIntegrity {
	const none: EditIntegrity = { findings: [], text: "" };
	if (input.before === undefined || input.before === input.after) return none;
	const b = parse(input.before);
	if (typeof b === "string") return { ...none, abstained: `before: ${b}` };
	const a = parse(input.after);
	if (typeof a === "string") return { ...none, abstained: `after: ${a}` };

	const out: string[] = [];

	// 4. Interface.
	if (b.moduleName !== a.moduleName) out.push(`Interface changed: module ${b.moduleName} -> ${a.moduleName}`);
	if (b.ports && a.ports) {
		for (const [n, p] of b.ports) {
			const q = a.ports.get(n);
			if (!q) out.push(`Interface changed: port ${n} removed`);
			else if (q.dir !== p.dir) out.push(`Interface changed: port ${n} ${p.dir} -> ${q.dir}`);
			else if (q.range !== p.range) out.push(`Interface changed: port ${n} width ${p.range || "1"} -> ${q.range || "1"}`);
		}
		for (const n of a.ports.keys()) if (!b.ports.has(n)) out.push(`Interface changed: port ${n} added`);
	}
	for (const n of b.params) if (!a.params.has(n)) out.push(`Interface changed: parameter ${n} removed`);
	for (const n of a.params) if (!b.params.has(n)) out.push(`Interface changed: parameter ${n} added`);

	const byName = (p: Parsed) => {
		const m = new Map<string, Assign[]>();
		for (const x of p.assigns) m.set(x.name, [...(m.get(x.name) ?? []), x]);
		return m;
	};
	const bm = byName(b);
	const am = byName(a);
	const portDir = (n: string) => b.ports?.get(n)?.dir;

	// 2. Driver lost.
	const lost = new Set<string>();
	for (const [n, list] of bm) {
		if (!list.length || am.has(n) || a.instNames.has(n)) continue;
		if (b.ports?.get(n)?.dir === "input" || (b.ports && !b.ports.has(n) && count(a.text, n) === 0)) continue;
		if (count(a.text, n) === 0) continue;
		lost.add(n);
		out.push(`${n} (${portDir(n) === "output" ? "output" : "internal"}) had a driver before this edit and has none now.`);
	}

	// 3. Operational update lost.
	const opLost = new Set<string>();
	for (const [n, list] of bm) {
		const op = list.find((x) => x.kind === "op" || x.kind === "cont");
		const now = am.get(n);
		if (!op || !now || lost.has(n)) continue;
		if (!now.some((x) => x.kind === "reset") || now.some((x) => x.kind !== "reset")) continue;
		if (!list.some((x) => x.kind === "reset")) continue;
		const ln = lineOf(b, op.pos);
		const stmt = normLine(b.lines[ln - 1] ?? "").slice(0, 70);
		opLost.add(n);
		const repl = [...am.keys()].find((k) => k !== n && !bm.has(k) && k.includes(n));
		out.push(
			`${n} is now assigned only under reset; before this edit it was also updated at line ${ln} (${stmt})${repl ? `; ${repl} is assigned instead` : ""}.`,
		);
	}

	// 1. Removed and not re-added: the deleted lines behind a lost driver or a lost update (evidence only).
	// A target that is still driven in another form (ternary on reset, continuous assign) was refactored, not lost.
	const afterLines = new Set(a.lines.map(normLine));
	const nameAt = new Map<number, string>();
	for (const x of b.assigns) nameAt.set(lineOf(b, x.pos), x.name);
	let removed = 0;
	for (let i = 0; i < b.lines.length && removed < MAX_REMOVED; i++) {
		const norm = normLine(b.lines[i] ?? "");
		if (!norm || afterLines.has(norm)) continue;
		const target = nameAt.get(i + 1);
		// A target that no longer appears at all was renamed or rewritten away (same rule as driver lost).
		if (!target || !(lost.has(target) || opLost.has(target))) continue;
		const now = am.get(target) ?? [];
		const was = bm.get(target) ?? [];
		const wasReset = was.find((x) => lineOf(b, x.pos) === i + 1)?.kind === "reset";
		// Another assignment of the same kind remains: this is a modification, not a deletion.
		if (now.some((x) => (wasReset ? x.kind === "reset" : x.kind !== "reset"))) continue;
		out.push(`Removed and not re-added: ${i + 1}| ${norm.slice(0, 80)}`);
		removed++;
	}

	const findings: string[] = [];
	let chars = 0;
	for (const f of out) {
		if (findings.length >= MAX_FINDINGS || chars + f.length > MAX_CHARS) break;
		findings.push(f);
		chars += f.length + 1;
	}
	return { findings, text: findings.join("\n") };
}
