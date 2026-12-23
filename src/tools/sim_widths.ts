// RV5: after a failed simulation, state comparisons that the simulated widths make impossible. Icarus writes every
// scope's parameter values and signal widths into its compiled file (.build/sim.out), so nothing is evaluated here:
//   S_… .scope module, "dut" "counter" 3 3, 4 35 0, S_…;      instance, module, where it is instantiated and defined
//   P_… .param/l "LIMIT" 0 4 42, +C4<…1000>;                  value in bits (+ marks a signed value)
//   v…_0 .var "count", 2 0;                                    msb lsb; .var/s, .var/i, .net/s are signed
// The source then gives the comparison: a plain signal (or $unsigned(name)) against a parameter or literal, in the design,
// or a generated bench's check(...)/check_hex(...) against a literal. Facts only, at most two lines, no suggested fix.
// Silent when the file is not Icarus output, a name is ambiguous, the signal is signed, the expression is more than a
// plain name, both sides are constants, or instances of the module disagree on the width or the value.
import path from "node:path";
import { blank } from "./hdl_check.ts";

type Signal = { width: number; signed: boolean } | "other";
type Param = { value: bigint } | "other";
export type VvpScope = { id: string; kind: string; name: string; type: string; file?: string; parent?: string; params: Map<string, Param>; signals: Map<string, Signal> };
export type Vvp = { scopes: VvpScope[]; files: string[] };

const SCOPE = /^(S_\w+) \.scope (\w+), "((?:[^"\\]|\\.)*)" "((?:[^"\\]|\\.)*)" (\d+) \d+(?:, (\d+) \d+ \d+(?:, (S_\w+))?)?;/;
const VAR = /^\S+ \.(var|net)8?(?:\/(\w+))? "((?:[^"\\]|\\.)*)", (-?\d+) (-?\d+)/;
const PARAM = /^\S+ \.param\/(\w+) "((?:[^"\\]|\\.)*)" \d+ \d+ \d+, (\+?)C4<([01xz]+)>/;
const OTHER_PARAM = /^\S+ \.param\/\w+ "((?:[^"\\]|\\.)*)"/;
const ARRAY = /^\S+ \.array\S* "((?:[^"\\]|\\.)*)"/;

/** The scopes, parameters and signal widths of an Icarus vvp file; undefined for anything else. */
export function parseVvp(raw: string): Vvp | undefined {
	const text = raw.replace(/\r\n?/g, "\n");
	if (!/^#![^\n]*\n:ivl_version /.test(text.slice(0, 400))) return undefined;
	const lines = text.split("\n");
	const scopes: VvpScope[] = [];
	let current: VvpScope | undefined;
	const files: string[] = [];
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i]!;
		const scope = SCOPE.exec(line);
		if (scope) {
			const [, id, kind, name, type, file, defFile, parent] = scope;
			current = { id: id!, kind: kind!, name: name!, type: type!, file: defFile ?? file, ...(parent ? { parent } : {}), params: new Map(), signals: new Map() };
			scopes.push(current);
			continue;
		}
		if (/^S_\w+ \.scope /.test(line)) { current = undefined; continue; }
		// Functors and events sit among a scope's declarations; its code section starts with "    .scope S_…;".
		if (/^\s+\.scope S_/.test(line)) current = undefined;
		const files_ = /^:file_names (\d+);/.exec(line);
		if (files_) {
			// Names are written as given, Windows backslashes unescaped: read them literally.
			for (let k = 0; k < Number(files_[1]); k++) files.push((lines[++i] ?? "").trim().replace(/;$/, "").replace(/^"|"$/g, ""));
			continue;
		}
		if (!current) continue;
		const v = VAR.exec(line);
		if (v) {
			const [, , flavour = "", name, msb, lsb] = v;
			const plain = flavour === "" || flavour === "2u";
			const signed = flavour === "s" || flavour === "i" || flavour === "2s";
			const entry: Signal = plain || signed ? { width: Math.abs(Number(msb) - Number(lsb)) + 1, signed } : "other";
			current.signals.set(name!, current.signals.has(name!) ? "other" : entry);
			continue;
		}
		const p = PARAM.exec(line);
		if (p) {
			const [, kind, name, signed, bits] = p;
			const value = kind !== "l" || /[xz]/.test(bits!) || (signed && bits!.length > 1 && bits![0] === "1") ? "other" : { value: BigInt(`0b${bits}`) };
			current.params.set(name!, value);
			continue;
		}
		const other = OTHER_PARAM.exec(line) ?? ARRAY.exec(line);
		if (other) {
			if (line.includes(".param/")) current.params.set(other[1]!, "other");
			else current.signals.set(other[1]!, "other");
		}
	}
	return { scopes, files };
}

/** A sized or unsized unsigned literal: 8'hFF, 'd16, 16, 4'b1_000. Undefined for signed, x/z or anything else. */
export function literalValue(text: string): bigint | undefined {
	const t = text.replace(/_/g, "");
	if (/^\d+$/.test(t)) return BigInt(t);
	const m = /^(\d*)'([bBoOdDhH])([0-9a-fA-F]+)$/.exec(t);
	if (!m) return undefined;
	const base = { b: 2, o: 8, d: 10, h: 16 }[m[2]!.toLowerCase() as "b" | "o" | "d" | "h"];
	const digits = m[3]!.toLowerCase();
	if (![...digits].every((c) => parseInt(c, base) < base)) return undefined;
	let value = 0n;
	for (const c of digits) value = value * BigInt(base) + BigInt(parseInt(c, base));
	// A sized literal keeps only its size's bits (Verilog truncates it); report what the simulator compared.
	return m[1] ? value & ((1n << BigInt(m[1])) - 1n) : value;
}

export type Source = { rel: string; text: string };
type Operand = { text: string; name?: string; literal?: bigint };

const NAME = String.raw`[A-Za-z_][A-Za-z0-9_$]*`;
const LITERAL = String.raw`\d*'[bBoOdDhH][0-9a-fA-F_]+|\d[\d_]*`;
const OPERAND = String.raw`\$unsigned\s*\(\s*${NAME}\s*\)|${NAME}|${LITERAL}`;
const COMPARISON = new RegExp(String.raw`(${OPERAND})\s*(===|!==|==|!=|>=|>)\s*(${OPERAND})`, "g");
// The label is a string, which blank() has turned into spaces.
const CHECK_CALL = new RegExp(String.raw`\b(check|check_hex)\s*\(\s*(?:"[^"\n]*")?\s*,\s*(${OPERAND})\s*,\s*(${LITERAL})\s*\)\s*;`, "g");

function operand(text: string): Operand {
	const unsigned = /^\$unsigned\s*\(\s*([A-Za-z_][A-Za-z0-9_$]*)\s*\)$/.exec(text);
	if (unsigned) return { text, name: unsigned[1]! };
	if (/^[A-Za-z_]/.test(text)) return { text, name: text };
	const literal = literalValue(text);
	return literal === undefined ? { text } : { text, literal };
}

/** The comparison stands alone: no operator binds to either side, so its sides are exactly a plain name and a constant. */
function standsAlone(code: string, start: number, end: number): boolean {
	const before = code.slice(0, start).replace(/\s+$/, "");
	const after = code.slice(end).replace(/^\s+/, "");
	const left = /(?:\(|&&|\|\||\?|:|,|(?:^|[^=<>!])=)$/.test(before) && !/(?:\.|'|\$|[A-Za-z0-9_])$/.test(before);
	const right = /^(?:\)|&&|\|\||\?|;|,|:)/.test(after);
	return left && right;
}

const lineAt = (text: string, index: number) => text.slice(0, index).split("\n").length;
const sameFile = (workspace: string, a: string, b: string) => path.resolve(workspace, a).toLowerCase() === path.resolve(workspace, b).toLowerCase();
const range = (width: number) => `0 to ${(1n << BigInt(width)) - 1n}`;

type Fact = { en: string; ja: string };

/** Per instance of one module: the signal's width and, for a parameter, its value; undefined unless all agree. */
function agreed(instances: VvpScope[], signal: string, param?: string): { width: number; value?: bigint } | undefined {
	let width: number | undefined;
	let value: bigint | undefined;
	for (const scope of instances) {
		const s = scope.signals.get(signal);
		if (!s || s === "other" || s.signed || scope.params.has(signal)) return undefined;
		if (width !== undefined && width !== s.width) return undefined;
		width = s.width;
		if (param !== undefined) {
			const p = scope.params.get(param);
			if (!p || p === "other" || scope.signals.has(param)) return undefined;
			if (value !== undefined && value !== p.value) return undefined;
			value = p.value;
		}
	}
	return width === undefined ? undefined : { width, ...(value !== undefined ? { value } : {}) };
}

/** Names declared more than once under any instance (in a nested block, task or function too): never reported. */
function nestedNames(vvp: Vvp, instances: VvpScope[]): Set<string> {
	const ids = new Set(instances.map((s) => s.id));
	const out = new Set<string>();
	let grew = true;
	while (grew) {
		grew = false;
		for (const scope of vvp.scopes) if (scope.kind !== "module" && scope.parent && ids.has(scope.parent) && !ids.has(scope.id)) { ids.add(scope.id); grew = true; for (const name of scope.signals.keys()) out.add(name); }
	}
	return out;
}

/**
 * Facts about comparisons that can never be true (or are always true) at the simulated widths and parameter values,
 * from the compiled Icarus file and the sources it was built from. At most two, design comparisons first.
 */
export function widthFacts(vvpText: string | undefined, sources: readonly Source[], workspace: string, ja = false): string[] {
	// Only ever adds information to a failed run: anything unexpected in the file means no facts, never an error.
	try {
		return collectFacts(vvpText, sources, workspace, ja);
	} catch {
		return [];
	}
}

function collectFacts(vvpText: string | undefined, sources: readonly Source[], workspace: string, ja: boolean): string[] {
	const vvp = vvpText === undefined ? undefined : parseVvp(vvpText);
	if (!vvp) return [];
	const facts: Fact[] = [];
	const checks: Fact[] = [];
	const said = new Set<string>();
	const modules = new Map<string, VvpScope[]>();
	for (const scope of vvp.scopes) if (scope.kind === "module") modules.set(`${scope.type}\u0000${scope.file}`, [...(modules.get(`${scope.type}\u0000${scope.file}`) ?? []), scope]);
	for (const instances of modules.values()) {
		const first = instances[0]!;
		const fileName = first.file === undefined ? undefined : vvp.files[Number(first.file)];
		const source = fileName === undefined ? undefined : sources.find((s) => sameFile(workspace, s.rel, fileName));
		if (!source) continue;
		const text = source.text.replace(/\r\n?/g, "\n");
		const code = blank(text);
		const header = new RegExp(String.raw`\bmodule\s+${first.type.replace(/\$/g, "\\$")}\b`).exec(code);
		if (!header) continue;
		const end = code.indexOf("endmodule", header.index);
		const body = { start: header.index, end: end === -1 ? code.length : end };
		const nested = nestedNames(vvp, instances);
		const generated = /\btask\s+check_hex\s*;/.test(code) && /\binput(?:\s+signed)?\s*\[63:0\]\s*got\s*,\s*wanted\s*;/.test(code);
		for (const m of code.slice(body.start, body.end).matchAll(COMPARISON)) {
			const start = body.start + m.index!;
			if (!standsAlone(code, start, start + m[0].length)) continue;
			const [a, op, b] = [operand(m[1]!), m[2]!, operand(m[3]!)];
			// One side is a signal of this module; the other a parameter of it or a literal.
			const signal = a.name && !first.params.has(a.name) ? a : b.name && !first.params.has(b.name) ? b : undefined;
			const other = signal === a ? b : a;
			if (!signal?.name || nested.has(signal.name) || (signal === b && !/^(?:===|!==|==|!=)$/.test(op))) continue;
			const param = other.name;
			if (param === undefined && other.literal === undefined) continue;
			const sized = agreed(instances, signal.name, param);
			if (!sized) continue;
			const value = param === undefined ? other.literal! : sized.value!;
			const max = (1n << BigInt(sized.width)) - 1n;
			const never = (op === "==" || op === "===" || op === ">=") ? value > max : op === ">" ? value >= max : false;
			const always = (op === "!=" || op === "!==") && value > max;
			if (!never && !always) continue;
			const shown = text.slice(start, start + m[0].length).replace(/\s+/g, " ");
			if (said.has(`${source.rel}\u0000${shown}`)) continue;
			said.add(`${source.rel}\u0000${shown}`);
			const where = `${source.rel}:${lineAt(text, start)}`;
			const width = `\`${signal.name}\` is ${sized.width} bit${sized.width === 1 ? "" : "s"} (${range(sized.width)})`;
			const widthJa = `\`${signal.name}\` は ${sized.width} ビット（0〜${max}）`;
			facts.push({
				en: `${param ? `With ${param} = ${value}, ` : ""}${width}, so \`${shown}\` ${never ? "can never be true" : "is always true"} (${where}).`,
				ja: `${param ? `${param} = ${value} のとき、` : ""}${widthJa}なので、\`${shown}\` は${never ? "決して成り立ちません" : "常に成り立ちます"}（${where}）。`,
			});
		}
		if (!generated) continue;
		const seen = new Map<string, { count: number; width: number; call: string; where: string }>();
		for (const m of code.slice(body.start, body.end).matchAll(CHECK_CALL)) {
			const start = body.start + m.index!;
			const got = operand(m[2]!);
			const wanted = literalValue(m[3]!);
			if (!got.name || wanted === undefined || nested.has(got.name)) continue;
			const sized = agreed(instances, got.name);
			if (!sized || wanted <= (1n << BigInt(sized.width)) - 1n) continue;
			const call = text.slice(start, start + m[0].length).replace(/\s+/g, " ").replace(/;$/, "");
			const where = `${source.rel}:${lineAt(text, start)}`;
			const known = seen.get(got.name);
			if (known) { known.count++; continue; }
			seen.set(got.name, { count: 1, width: sized.width, call, where });
		}
		for (const [name, s] of seen) {
			const more = s.count - 1;
			checks.push({
				en: `\`${name}\` is ${s.width} bit${s.width === 1 ? "" : "s"} (${range(s.width)}), so \`${s.call}\` can never pass (${s.where}${more ? `; ${more} more check${more === 1 ? "" : "s"} of \`${name}\` like it` : ""}).`,
				ja: `\`${name}\` は ${s.width} ビット（0〜${(1n << BigInt(s.width)) - 1n}）なので、\`${s.call}\` は決して合格しません（${s.where}${more ? `。\`${name}\` の同様のチェックがほかに ${more} 件` : ""}）。`,
			});
		}
	}
	return [...facts, ...checks].slice(0, 2).map((f) => ja ? f.ja : f.en);
}
