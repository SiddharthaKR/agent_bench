// FROZEN copy of src/knowledge/rtl-refs.ts at 0808918 for the D0 arm (original D). Do not edit: only the index path differs.
/**
 * Offline, optional retrieval over a small curated index of pulp-platform/common_cells (pinned in library/rtl-refs/).
 * Lexical BM25 only: no network, no embeddings, no new dependencies. Callers opt in; AGENT_BENCH_RTL_REFS=0 forces it off.
 * Returns background engineering references (never a fix) or nothing when no reference applies.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export interface RtlReference {
	id: string;
	title: string;
	/** github url@sha:lines of the material shown. */
	source: string;
	license: string;
	/** When this reference applies. */
	applies: string;
	text: string;
	score: number;
}

export interface RtlRefQuery { text: string; source?: string }
export interface RtlRefOptions { limit?: number; maxTokens?: number; minScore?: number; indexPath?: string }

interface Excerpt { start: number; end: number; note: string; text: string }
interface ModuleEntry {
	kind: "module"; id: string; module: string; file: string; summary: string; applies: string; notApplies: string;
	keywords: string; excerpts: Excerpt[]; tags: Record<string, string>; interface: string; parameters: string; dependencies: string;
}
interface PrincipleEntry { kind: "principle"; id: string; title: string; applies: string; text: string; keywords: string; provenance: string[] }
interface Index { repository: string; sha: string; shortSha: string; license: string; entries: ModuleEntry[]; principles: PrincipleEntry[] }

export const DEFAULT_RTL_REFS_INDEX = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "index.json");
export const RTL_REFS_MAX_TOKENS = 500;
export const RTL_REFS_DEFAULT_MIN_SCORE = 6.0;

/** Retrieval is on only when the caller opts in and the environment does not force it off. */
export function rtlRefsEnabled(optIn: boolean | undefined): boolean {
	return optIn === true && process.env.AGENT_BENCH_RTL_REFS !== "0";
}

const STOP = new Set(("the a an and or of to in on is are was were be with without for from at by as it this that these those not no if else then than when while " +
	"error errors fail fails failed failure expected expect observed observe got cycle cycles random test tests check checks module logic input output assign always begin end " +
	"posedge negedge parameter int reg wire clk clock data value values line file case true false pass passed run runs time bit bits one two three after before " +
	"should must can will cannot does did has have had use used using code design problem issue wrong bug fix make made get set sim simulation testbench tb dut " +
	"index python typeerror valueerror traceback list function string").split(/\s+/));
const ALIAS: Record<string, string> = { ptr: "pointer", wr: "write", rd: "read", cnt: "count", idx: "index", rst: "reset", gnt: "grant", req: "request", en: "enable", wptr: "pointer", rptr: "pointer", vld: "valid", rdy: "ready" };

/** Lowercase tokens: split on _ and camelCase, light plural stemming, aliases; CJK runs become bigrams. Deterministic. */
export function tokenize(text: string): string[] {
	const out: string[] = [];
	const spaced = text.replace(/([a-z0-9])([A-Z])/g, "$1 $2");
	for (const m of spaced.matchAll(/[A-Za-z][A-Za-z0-9]*|[\u3040-\u30ff\u4e00-\u9fff\uff66-\uff9f]+/g)) {
		const raw = m[0];
		if (/^[A-Za-z]/.test(raw)) {
			let t = raw.toLowerCase();
			if (t.length > 3 && t.endsWith("s") && !t.endsWith("ss")) t = t.slice(0, -1);
			t = ALIAS[t] ?? t;
			if (t.length > 1 && !STOP.has(t)) out.push(t);
		} else if (raw.length === 1) out.push(raw);
		else for (let i = 0; i < raw.length - 1; i++) out.push(raw.slice(i, i + 2));
	}
	return out;
}

interface Doc { entry: ModuleEntry | PrincipleEntry; tf: Map<string, number>; len: number }
interface Prepared { index: Index; docs: Doc[]; df: Map<string, number>; avg: number }
const cache = new Map<string, Prepared>();

function addTerms(tf: Map<string, number>, text: string, weight: number): number {
	let n = 0;
	for (const t of tokenize(text)) { tf.set(t, (tf.get(t) ?? 0) + weight); n += weight; }
	return n;
}

function prepare(indexPath: string): Prepared {
	const hit = cache.get(indexPath);
	if (hit) return hit;
	const index = JSON.parse(readFileSync(indexPath, "utf8")) as Index;
	const docs: Doc[] = [];
	for (const e of index.entries) {
		const tf = new Map<string, number>();
		let len = addTerms(tf, e.keywords, 3);
		len += addTerms(tf, `${e.id} ${e.module}`, 2);
		len += addTerms(tf, `${e.summary} ${e.applies} ${Object.values(e.tags).join(" ")}`, 1);
		docs.push({ entry: e, tf, len });
	}
	for (const p of index.principles) {
		const tf = new Map<string, number>();
		let len = addTerms(tf, p.keywords, 3);
		len += addTerms(tf, p.title, 2);
		len += addTerms(tf, `${p.applies} ${p.text}`, 1);
		docs.push({ entry: p, tf, len });
	}
	const df = new Map<string, number>();
	for (const d of docs) for (const t of d.tf.keys()) df.set(t, (df.get(t) ?? 0) + 1);
	const prepared = { index, docs, df, avg: docs.reduce((s, d) => s + d.len, 0) / Math.max(1, docs.length) };
	cache.set(indexPath, prepared);
	return prepared;
}

/** Failure text counts fully; identifiers only found in the source count half and only when they exist in the index vocabulary. */
function buildQuery(q: RtlRefQuery, df: Map<string, number>): Map<string, number> {
	const terms = new Map<string, number>();
	for (const t of tokenize(q.text)) terms.set(t, 1);
	if (q.source) {
		let added = 0;
		for (const t of tokenize(q.source)) {
			if (added >= 60) break;
			if (df.has(t) && !terms.has(t)) { terms.set(t, 0.5); added++; }
		}
	}
	return terms;
}

const K1 = 1.2;
const B = 0.75;
function bm25(doc: Doc, query: Map<string, number>, p: Prepared): number {
	const n = p.docs.length;
	let score = 0;
	for (const [t, qw] of query) {
		const f = doc.tf.get(t);
		if (!f) continue;
		const d = p.df.get(t) ?? 0;
		const idf = Math.log(1 + (n - d + 0.5) / (d + 0.5));
		score += qw * idf * (f * (K1 + 1)) / (f + K1 * (1 - B + B * doc.len / p.avg));
	}
	return score;
}

const est = (s: string): number => Math.ceil(s.length / 4);
const HEADER = (sha: string) => `Engineering references (pulp-platform/common_cells @${sha}, Solderpad 0.51); background only, not a fix:`;

function trimText(text: string, max: number): string {
	if (text.length <= max) return text;
	const cut = text.slice(0, Math.max(0, max - 1));
	const stop = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("\n"));
	return (stop > max * 0.5 ? cut.slice(0, stop + 1) : cut.trimEnd()) + (stop > max * 0.5 ? "" : "…");
}

function bestExcerpt(e: ModuleEntry, query: Map<string, number>): Excerpt | undefined {
	let best: Excerpt | undefined; let bestScore = -1;
	for (const x of e.excerpts) {
		let s = 0;
		for (const t of tokenize(`${x.note} ${x.text}`)) s += query.get(t) ?? 0;
		if (s > bestScore) { best = x; bestScore = s; }
	}
	return best;
}

interface Draft { id: string; title: string; applies: string; license: string; score: number; body: string; excerpt?: { lines: string[]; start: number; note: string }; sourceBase: string; sourceLines?: string }

function render(d: Draft, bodyBudget: number): RtlReference {
	let text = d.body;
	let source = d.sourceBase;
	if (d.excerpt) {
		const summary = trimText(d.body, Math.min(d.body.length, Math.max(60, Math.floor(bodyBudget * 0.55))));
		let room = bodyBudget - summary.length - 1;
		const kept: string[] = [];
		for (const [i, l] of d.excerpt.lines.entries()) {
			const row = `${d.excerpt.start + i}: ${l.trim()}`;
			if (room - row.length - 1 < 0) break;
			kept.push(row); room -= row.length + 1;
		}
		text = kept.length ? `${summary}\n${kept.join("\n")}` : summary;
		if (kept.length) source = `${d.sourceBase}:L${d.excerpt.start}-${d.excerpt.start + kept.length - 1}`;
	} else text = trimText(d.body, bodyBudget);
	return { id: d.id, title: d.title, source, license: d.license, applies: d.applies, text, score: Math.round(d.score * 100) / 100 };
}

const overhead = (d: Draft, i: number): number => `[${i + 1}] ${d.title} | applies when: ${d.applies}\n`.length + `source: ${d.sourceBase}:L000-000\n`.length;

export function retrieveRtlReferences(query: RtlRefQuery, opts: RtlRefOptions = {}): RtlReference[] {
	if (process.env.AGENT_BENCH_RTL_REFS === "0") return [];
	const limit = Math.max(1, Math.min(3, opts.limit ?? 3));
	const maxTokens = opts.maxTokens ?? RTL_REFS_MAX_TOKENS;
	const minScore = opts.minScore ?? RTL_REFS_DEFAULT_MIN_SCORE;
	let p: Prepared;
	try { p = prepare(opts.indexPath ?? DEFAULT_RTL_REFS_INDEX); } catch { return []; }
	const q = buildQuery(query, p.df);
	if (!q.size) return [];
	const ranked = p.docs.map((d) => ({ d, s: bm25(d, q, p) })).filter((r) => r.s >= minScore)
		.sort((a, b) => b.s - a.s || (a.d.entry.id < b.d.entry.id ? -1 : 1));
	if (!ranked.length) return [];
	const top = ranked[0]!.s;
	const picked = ranked.filter((r) => r.s >= top * 0.5).slice(0, limit);
	const base = `https://github.com/${p.index.repository.replace(/^https?:\/\/github\.com\//, "")}@${p.index.shortSha}`;
	let drafts: Draft[] = picked.map(({ d, s }) => {
		const e = d.entry;
		if (e.kind === "module") {
			const x = bestExcerpt(e, q);
			return {
				id: e.id, title: e.module, applies: e.applies, license: p.index.license, score: s, body: e.summary,
				excerpt: x ? { lines: x.text.split("\n"), start: x.start, note: x.note } : undefined, sourceBase: `${base}:src/${e.file.replace(/^src\//, "")}`,
			};
		}
		return {
			id: e.id, title: e.title, applies: e.applies, license: p.index.license, score: s, body: e.text,
			sourceBase: `${base}:${e.provenance.map((x) => x.replace("#", ":")).join("; ")}`,
		};
	});
	const total = maxTokens * 4 - HEADER(p.index.shortSha).length - 1;
	while (drafts.length) {
		const fixed = drafts.reduce((s, d, i) => s + overhead(d, i), 0);
		const room = total - fixed;
		if (room / drafts.length >= 120) {
			const share = Math.floor(room / drafts.length);
			return drafts.map((d) => render(d, share));
		}
		drafts = drafts.slice(0, -1);
	}
	return [];
}

export function formatRtlReferences(refs: RtlReference[]): string {
	if (!refs.length) return "";
	const sha = (/@([0-9a-f]{7})/.exec(refs[0]!.source) ?? [])[1] ?? "pinned";
	const lines = [HEADER(sha)];
	refs.forEach((r, i) => {
		lines.push(`[${i + 1}] ${r.title} | applies when: ${r.applies}`, r.text, `source: ${r.source}`);
	});
	return lines.join("\n");
}

export { est as estimateRtlRefTokens };
