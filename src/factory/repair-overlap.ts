/** REL3-A6 D2: explain one reachable lost update, never a verdict, a patch or a design requirement.
 * Deliberately narrow: one scalar counter written by two nonblocking assignments in adjacent independent ifs of the same
 * clocked block, whose guards both held at a harness-sampled simultaneous transfer (the AB_OVERLAP evidence line) that
 * precedes a measured mismatch on a flag derived from that counter. Anything else returns undefined. */

const NAME = "[A-Za-z_]\\w{0,63}";
const MARKER = new RegExp(`^AB_OVERLAP cycle=(\\d{1,9}) occupancy=(\\d{1,9}) clock=(${NAME}) write=(${NAME}):([01]),(${NAME}):([01]) read=(${NAME}):([01]),(${NAME}):([01])$`);
const MISMATCH = /\bcycle (\d{1,9}): ([A-Za-z_]\w{0,63}) expected ([01]+) observed ([01]+) with \d{1,9} stored \(capacity (\d{1,9})\)/;
const KEYWORDS = new Set(["begin", "end", "if", "else", "case", "casez", "casex", "endcase", "for", "while", "repeat", "forever", "fork", "join", "always", "always_ff", "always_comb", "always_latch", "assign", "module", "endmodule", "posedge", "negedge", "or", "initial", "unique", "priority"]);
const DECL = new Set(["logic", "reg", "wire", "bit", "var"]);

interface Tok { t: string; pos: number }
type Stmt =
	| { kind: "block"; stmts: Stmt[] }
	| { kind: "if"; cond: Tok[]; then: Stmt; else?: Stmt }
	| { kind: "assign"; nonblocking: boolean; lhs: string; indexed: boolean; rhs: Tok[]; pos: number };
type Pair = Map<string, string>;

function tokenize(code: string): Tok[] | undefined {
	const re = /\s+|(\d*'[sS]?[bBoOdDhH]?[0-9a-fA-FxXzZ_?]+|\d[\d_]*|[A-Za-z_$][\w$]*|===|!==|<=|>=|==|!=|&&|\|\||<<|>>|[-+*/%&|^~!<>=?:;,.()[\]{}@#])/y;
	const toks: Tok[] = [];
	while (re.lastIndex < code.length) {
		const at = re.lastIndex;
		const m = re.exec(code);
		if (!m) return;
		if (m[1]) toks.push({ t: m[1], pos: at + m[0].indexOf(m[1]) });
	}
	return toks;
}

const isIdent = (t: string | undefined) => !!t && /^[A-Za-z_]\w*$/.test(t) && !KEYWORDS.has(t);
/** Conventional reset names only, matched per underscore-separated token (rst, arst_n, rst_ni, sys_reset), never as a substring (burst). */
const RESET_TOKEN = /^(?:[ans]?rst[bn]?|[ans]?reset[bn]?)$/i;
export const isResetName = (t: string) => t.split("_").some(part => RESET_TOKEN.test(part));

/** Recursive-descent parser for the few statement forms this helper understands; anything else throws. */
function parser(toks: Tok[]) {
	let i = 0;
	const at = (k = i) => toks[k]?.t;
	const fail = (): never => { throw new Error("unsupported"); };
	const close = (open: string, shut: string): number => {
		if (at() !== open) fail();
		let depth = 0;
		for (let k = i; k < toks.length; k++) {
			if (at(k) === open) depth++;
			else if (at(k) === shut && --depth === 0) return k;
		}
		return fail();
	};
	const stmt = (): Stmt => {
		const t = at();
		if (t === "begin") {
			i++;
			if (at() === ":") i += 2;
			const stmts: Stmt[] = [];
			while (at() !== "end") { if (i >= toks.length) fail(); stmts.push(stmt()); }
			i++;
			if (at() === ":") i += 2;
			return { kind: "block", stmts };
		}
		if (t === "if") {
			i++;
			const end = close("(", ")");
			const cond = toks.slice(i + 1, end);
			i = end + 1;
			const then = stmt();
			if (at() !== "else") return { kind: "if", cond, then };
			i++;
			return { kind: "if", cond, then, else: stmt() };
		}
		if (!isIdent(t)) return fail();
		const pos = toks[i]!.pos;
		i++;
		let indexed = false;
		while (at() === "[") { i = close("[", "]") + 1; indexed = true; }
		const op = at();
		if (op !== "<=" && op !== "=") fail();
		const start = ++i;
		while (at() !== ";") { if (i >= toks.length || KEYWORDS.has(at()!)) fail(); i++; }
		const rhs = toks.slice(start, i++);
		return { kind: "assign", nonblocking: op === "<=", lhs: t!, indexed, rhs, pos };
	};
	return { stmt, close, seek: (k: number) => { i = k; }, get index() { return i; } };
}

function stripParens(toks: Tok[]): Tok[] {
	while (toks.length >= 2 && toks[0]!.t === "(" && toks[toks.length - 1]!.t === ")") {
		let depth = 0, whole = true;
		for (let k = 0; k < toks.length; k++) {
			if (toks[k]!.t === "(") depth++;
			else if (toks[k]!.t === ")" && --depth === 0 && k < toks.length - 1) { whole = false; break; }
		}
		if (!whole) break;
		toks = toks.slice(1, -1);
	}
	return toks;
}

/** A conjunction of (optionally negated) sampled names, evaluated on the sampled raw bits. Undefined when any gate is unobserved. */
function guardHolds(cond: Tok[], pair: Pair, valid: string): boolean | undefined {
	const terms: Tok[][] = [[]];
	let depth = 0;
	for (const tok of stripParens(cond)) {
		if (tok.t === "(") depth++;
		if (tok.t === ")") depth--;
		if (depth === 0 && (tok.t === "&&" || tok.t === "&")) terms.push([]);
		else terms[terms.length - 1]!.push(tok);
	}
	let holds = true, seenValid = false;
	for (const raw of terms) {
		const term = stripParens(raw);
		const neg = term[0]?.t === "!" || term[0]?.t === "~";
		const rest = neg ? stripParens(term.slice(1)) : term;
		if (rest.length !== 1) return;
		const bit = pair.get(rest[0]!.t);
		if (bit === undefined) return;
		if (rest[0]!.t === valid) seenValid = true;
		if ((bit === "1") === neg) holds = false;
	}
	return seenValid ? holds : undefined;
}

export function repairOverlapHint(source: string, failure: string): string | undefined {
	if (source.length > 32_768 || /timed?\s*out|timeout|inconclusive/i.test(failure)) return;
	const mismatch = MISMATCH.exec(failure);
	const markers = failure.match(/^AB_OVERLAP\b.*$/gm) ?? [];
	if (!mismatch || markers.length !== 1) return;
	const marker = MARKER.exec(markers[0]!.replace(/\r$/, ""));
	if (!marker || failure.indexOf("\nAB_OVERLAP") < mismatch.index) return;
	const [, mCycle, signal, expected, observed, capacity] = mismatch;
	const [, oCycle, occupancy, clock, wv, wvBit, wr, wrBit, rv, rvBit, rr, rrBit] = marker;
	if (expected === observed || Number(oCycle) >= Number(mCycle!)) return;
	if (Number(occupancy) < 1 || Number(occupancy) >= Number(capacity) || wvBit !== "1" || rvBit !== "1") return;
	const write: Pair = new Map([[wv!, wvBit!], [wr!, wrBit!]]);
	const read: Pair = new Map([[rv!, rvBit!], [rr!, rrBit!]]);
	if (write.size !== 2 || read.size !== 2 || [...write.keys()].some(name => read.has(name))) return;

	// Comments become spaces of equal length so offsets still give source line numbers.
	const code = source.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, " "));
	if (/["`\\]|\b(?:generate|function|task|class|package|interface|define)\b/.test(code) || code.match(/\bmodule\b/g)?.length !== 1) return;
	const toks = tokenize(code);
	if (!toks) return;
	const lineOf = (pos: number) => code.slice(0, pos).split("\n").length;

	interface Candidate { counter: string; lines: [number, number]; range: [number, number] }
	const candidates: Candidate[] = [];
	try {
		const p = parser(toks);
		for (let k = 0; k < toks.length; k++) {
			if (toks[k]!.t !== "always" && toks[k]!.t !== "always_ff") continue;
			if (toks[k + 1]?.t !== "@") continue;
			p.seek(k + 2);
			if (toks[k + 2]?.t !== "(") continue;
			const end = p.close("(", ")");
			// Only a plain `posedge clock`, optionally with one async reset edge; gated or extra edges are skipped.
			const sens = toks.slice(k + 3, end).map(tok => tok.t);
			const plain = sens.length === 2 || (sens.length === 5 && (sens[2] === "or" || sens[2] === ",") && (sens[3] === "posedge" || sens[3] === "negedge") && isIdent(sens[4]));
			if (!plain || sens[0] !== "posedge" || sens[1] !== clock) continue;
			const asyncReset = sens.length === 5 ? { name: sens[4]!, low: sens[3] === "negedge" } : undefined;
			p.seek(end + 1);
			let body = p.stmt();
			const range: [number, number] = [k, p.index];
			if (body.kind === "block" && body.stmts.length === 1 && body.stmts[0]!.kind === "if" && body.stmts[0]!.else) body = body.stmts[0]!;
			let scope: Stmt[];
			if (body.kind === "if" && body.else) {
				const reset = stripParens(body.cond);
				const negated = reset[0]?.t === "!" || reset[0]?.t === "~";
				const name = negated ? reset.slice(1) : reset;
				if (name.length !== 1 || !isResetName(name[0]!.t) || body.else.kind === "if") continue;
				if (asyncReset && (asyncReset.name !== name[0]!.t || asyncReset.low !== negated)) continue;
				scope = body.else.kind === "block" ? body.else.stmts : [body.else];
			} else if (asyncReset) continue;
			else scope = body.kind === "block" ? body.stmts : [body];

			const writes = (s: Stmt, name: string): Extract<Stmt, { kind: "assign" }>[] =>
				s.kind === "assign" ? (s.lhs === name ? [s] : []) : s.kind === "block" ? s.stmts.flatMap(x => writes(x, name)) : [...writes(s.then, name), ...(s.else ? writes(s.else, name) : [])];
			const flat = (s: Stmt) => s.kind === "assign" ? [s] : s.kind === "block" && s.stmts.every(x => x.kind === "assign") ? s.stmts as Extract<Stmt, { kind: "assign" }>[] : undefined;
			for (let n = 0; n + 1 < scope.length; n++) {
				const a = scope[n]!, b = scope[n + 1]!;
				if (a.kind !== "if" || b.kind !== "if" || a.else || b.else) continue;
				const aa = flat(a.then), bb = flat(b.then);
				if (!aa || !bb || [...aa, ...bb].some(s => !s.nonblocking)) continue;
				for (const x of aa) {
					if (x.indexed || aa.filter(s => s.lhs === x.lhs).length !== 1) continue;
					const ys = bb.filter(s => s.lhs === x.lhs);
					if (ys.length !== 1 || ys[0]!.indexed) continue;
					const y = ys[0]!;
					if (!x.rhs.some(tok => tok.t === x.lhs) || !y.rhs.some(tok => tok.t === x.lhs)) continue;
					if (scope.flatMap(s => writes(s, x.lhs)).length !== 2) continue;
					// A blocking write to a guard or the counter earlier in the block would invalidate the sampled bits.
					const watched = [x.lhs, ...a.cond.map(tok => tok.t), ...b.cond.map(tok => tok.t)];
					if (scope.slice(0, n).some(s => watched.some(w => writes(s, w).some(wr => !wr.nonblocking)))) continue;
					const fits = (g1: Tok[], g2: Tok[]) => guardHolds(g1, write, wv!) === true && guardHolds(g2, read, rv!) === true;
					if (!fits(a.cond, b.cond) && !fits(b.cond, a.cond)) continue;
					candidates.push({ counter: x.lhs, lines: [lineOf(x.pos), lineOf(y.pos)], range });
				}
			}
		}
	} catch {
		return;
	}
	if (candidates.length !== 1) return;
	const { counter, lines, range } = candidates[0]!;

	// Outside its block the counter may appear only in the module header, a declaration or the right side of an assign.
	const header = toks.findIndex(tok => tok.t === ";");
	for (let j = header + 1; j < toks.length; j++) {
		if (j >= range[0] && j < range[1]) { j = range[1] - 1; continue; }
		if (toks[j]!.t !== counter) continue;
		let start = j;
		while (start > 0 && toks[start - 1]!.t !== ";" && toks[start - 1]!.t !== "end" && start !== range[1]) start--;
		const head = toks[start]!.t;
		const lhsEnd = toks.findIndex((tok, k) => k > start && tok.t === "=");
		if (!(DECL.has(head) || (head === "assign" && lhsEnd > start && lhsEnd < j))) return;
	}
	// The measured flag is assigned once, from the same counter.
	const flags = toks.flatMap((tok, k) => tok.t === "assign" && toks[k + 1]?.t === signal ? [k] : []);
	if (flags.length !== 1 || toks[flags[0]! + 2]?.t !== "=") return;
	const flagEnd = toks.findIndex((tok, k) => k > flags[0]! && tok.t === ";");
	if (!toks.slice(flags[0]! + 3, flagEnd).some(tok => tok.t === counter)) return;

	const hint = `Hint: at cycle ${oCycle} (${occupancy} stored) ${wv} and ${rv} transferred together, before ${signal} mismatched at cycle ${mCycle}. Lines ${lines[0]} and ${lines[1]} both assign ${counter} with nonblocking updates on the same ${clock} edge; the later one (line ${lines[1]}) wins. Inspect how simultaneous operations update ${counter}.`;
	return hint.length <= 310 ? hint : undefined;
}
