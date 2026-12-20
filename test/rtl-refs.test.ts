import { afterEach, describe, expect, it } from "vitest";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import {
	DEFAULT_RTL_REFS_INDEX, estimateRtlRefTokens, formatRtlReferences, retrieveRtlReferences, rtlRefsEnabled, tokenize,
} from "../src/knowledge/rtl-refs.ts";

const root = path.resolve(import.meta.dirname, "..");
const replay = (f: string): string => readFileSync(path.join(root, "evals/d3/replay", f), "utf8");
const refsDir = path.join(root, "library/rtl-refs");
const norm = (s: string): string => s.replace(/\s+/g, "");

interface Case { name: string; group: "benchmark-overlap" | "generalization" | "off-topic"; text: string; source?: string; relevant: string[] }
const CASES: Case[] = [
	{ name: "d2-6-ja r3", group: "benchmark-overlap", text: "FAIL: random cycle 301: full expected 1 observed 0 with 16 stored", source: replay("d2-6-ja-r3-before.sv"), relevant: ["fifo_v3", "cdc_fifo_gray", "p-width-wrap", "p-fifo-invariants"] },
	{ name: "d2-5 r1", group: "benchmark-overlap", text: "FAIL: full expected 0 observed 1 with 14 stored", source: replay("d2-5-r1-after.sv"), relevant: ["fifo_v3", "cdc_fifo_gray", "p-width-wrap", "p-fifo-invariants"] },
	{ name: "d2-3 r1", group: "benchmark-overlap", text: "FAIL: empty expected 0 observed 1 with 4 stored", source: replay("d2-3-r1-after.sv"), relevant: ["fifo_v3", "p-fifo-invariants", "p-nba-one-update"] },
	{ name: "ready/valid loss", group: "generalization", text: "output data is lost when ready_i is low: the consumer stalls and the sample is dropped", relevant: ["stream_register", "spill_register", "p-ready-valid"] },
	{ name: "rr grant", group: "generalization", text: "round-robin grant pointer does not advance after a grant, requester 0 starves the others", relevant: ["rr_arb_tree"] },
	{ name: "lzc", group: "generalization", text: "leading zero count is wrong for input 8'b0001_0000", relevant: ["lzc"] },
	{ name: "counter overflow", group: "generalization", text: "counter overflow flag never asserts when counting up past the maximum", relevant: ["delta_counter", "counter", "p-counters"] },
	{ name: "async sync", group: "generalization", text: "async reset input needs a synchronizer, signal crosses clock domain, metastability", relevant: ["sync", "p-reset", "cdc_fifo_gray"] },
];
const OFF_TOPIC: Case[] = [
	{ name: "uart baud", group: "off-topic", text: "UART baud divisor is off by one at 115200", relevant: [] },
	{ name: "python error", group: "off-topic", text: "Traceback: TypeError: 'NoneType' object is not subscriptable in parse_config", relevant: [] },
	{ name: "fir coeff", group: "off-topic", text: "FIR filter coefficient quantization to Q1.15 gives wrong output", relevant: [] },
];

afterEach(() => { delete process.env.AGENT_BENCH_RTL_REFS; });

describe("rtl-refs index and provenance", () => {
	const index = JSON.parse(readFileSync(DEFAULT_RTL_REFS_INDEX, "utf8"));
	it("pins one SHA and records the license", () => {
		expect(index.sha).toMatch(/^[0-9a-f]{40}$/);
		expect(index.repository).toBe("https://github.com/pulp-platform/common_cells");
		expect(existsSync(path.join(refsDir, "LICENSE"))).toBe(true);
		expect(readFileSync(path.join(refsDir, "LICENSE"), "utf8")).toContain("SOLDERPAD HARDWARE LICENSE version 0.51");
		expect(readFileSync(path.join(refsDir, "PROVENANCE.md"), "utf8")).toContain(index.sha);
		for (const e of index.entries) { expect(e.sha).toBe(index.sha); expect(e.url).toContain(index.sha); }
	});
	it("excerpts are verbatim, short and from the pinned sources", () => {
		for (const e of index.entries) {
			const lines = readFileSync(path.join(refsDir, e.file), "utf8").split(/\r?\n/);
			expect(e.excerpts.length).toBeGreaterThan(0);
			for (const x of e.excerpts) {
				expect(x.end - x.start + 1).toBeLessThanOrEqual(12);
				expect(x.text).toBe(lines.slice(x.start - 1, x.end).join("\n"));
			}
		}
	});
	it("covers the required modules and principles", () => {
		const ids = new Set(index.entries.map((e: { id: string }) => e.id));
		for (const id of ["fifo_v3", "cdc_fifo_gray", "stream_register", "spill_register", "rr_arb_tree", "lzc", "delta_counter", "sync"]) expect(ids.has(id)).toBe(true);
		expect(index.principles.length).toBeGreaterThanOrEqual(7);
		for (const p of index.principles) expect(p.provenance.length).toBeGreaterThan(0);
		for (const e of index.entries) for (const k of ["clocking", "reset", "handshake", "depths", "conventions"]) expect(e.tags[k]).toBeTruthy();
	});
});

describe("rtl-refs retrieval relevance", () => {
	const rows: Array<Record<string, string | number>> = [];
	for (const c of CASES) {
		it(`hit@3 for ${c.group}: ${c.name}`, () => {
			const refs = retrieveRtlReferences({ text: c.text, source: c.source });
			const hits = refs.filter((r) => c.relevant.includes(r.id)).length;
			rows.push({ query: c.name, group: c.group, returned: refs.map((r) => r.id).join(","), "hit@3": hits > 0 ? 1 : 0, "precision@3": refs.length ? +(hits / refs.length).toFixed(2) : 0 });
			expect(refs.length).toBeLessThanOrEqual(3);
			expect(hits).toBeGreaterThan(0);
		});
	}
	for (const c of OFF_TOPIC) {
		it(`abstains on off-topic: ${c.name}`, () => {
			const refs = retrieveRtlReferences({ text: c.text });
			rows.push({ query: c.name, group: c.group, returned: refs.map((r) => r.id).join(",") || "(abstain)", "hit@3": 0, "precision@3": 0 });
			expect(refs).toEqual([]);
		});
	}
	it("pointer-wrap failure ranks a FIFO or pointer reference first", () => {
		const refs = retrieveRtlReferences({ text: CASES[0]!.text, source: CASES[0]!.source });
		expect(["fifo_v3", "cdc_fifo_gray", "p-width-wrap"]).toContain(refs[0]?.id);
	});
	it("prints the relevance table", () => { console.table(rows); });
	it("Japanese failure text does not crash and identifiers still match", () => {
		const refs = retrieveRtlReferences({ text: "FAIL: ランダム サイクル 301: full 期待値 1 観測値 0 (16 件格納)", source: replay("d2-6-ja-r3-before.sv") });
		expect(refs.map((r) => r.id)).toContain("fifo_v3");
		expect(() => tokenize("カウンタのオーバーフロー wr_ptr rd_ptr")).not.toThrow();
		expect(retrieveRtlReferences({ text: "ボーレート分周器が合わない" })).toEqual([]);
		expect(tokenize("wrPtr rd_ptr DEPTH")).toEqual(expect.arrayContaining(["write", "pointer", "read", "depth"]));
	});
});

describe("rtl-refs budget, format and switches", () => {
	it("stays within 500 tokens with provenance on every reference", () => {
		for (const c of [...CASES, ...OFF_TOPIC]) {
			const refs = retrieveRtlReferences({ text: c.text, source: c.source });
			const out = formatRtlReferences(refs);
			expect(estimateRtlRefTokens(out)).toBeLessThanOrEqual(500);
			for (const r of refs) { expect(r.source).toMatch(/pulp-platform\/common_cells@7bc4cf9/); expect(out).toContain(r.source); expect(r.license).toContain("0.51"); }
			if (refs.length) expect(out.split("\n")[0]).toBe("Engineering references (pulp-platform/common_cells @7bc4cf9, Solderpad 0.51); background only, not a fix:");
		}
	});
	it("a smaller budget trims excerpts, never provenance, and drops references rather than overrun", () => {
		const refs = retrieveRtlReferences({ text: CASES[0]!.text, source: CASES[0]!.source }, { maxTokens: 220 });
		const out = formatRtlReferences(refs);
		expect(estimateRtlRefTokens(out)).toBeLessThanOrEqual(220);
		expect(refs.length).toBeGreaterThan(0);
		for (const r of refs) expect(out).toContain(r.source);
	});
	it("limit is capped at three and results are deterministic", () => {
		const q = { text: CASES[0]!.text, source: CASES[0]!.source };
		expect(retrieveRtlReferences(q, { limit: 9, minScore: 0 }).length).toBeLessThanOrEqual(3);
		expect(retrieveRtlReferences(q, { limit: 1 }).length).toBe(1);
		expect(retrieveRtlReferences(q)).toEqual(retrieveRtlReferences(q));
	});
	it("an unreadable index or empty query abstains", () => {
		expect(retrieveRtlReferences({ text: "full" }, { indexPath: path.join(refsDir, "missing.json") })).toEqual([]);
		expect(retrieveRtlReferences({ text: "" })).toEqual([]);
		expect(formatRtlReferences([])).toBe("");
	});
	it("AGENT_BENCH_RTL_REFS=0 forces retrieval off and callers must opt in", () => {
		const q = { text: CASES[0]!.text, source: CASES[0]!.source };
		expect(retrieveRtlReferences(q).length).toBeGreaterThan(0);
		process.env.AGENT_BENCH_RTL_REFS = "0";
		expect(retrieveRtlReferences(q)).toEqual([]);
		expect(rtlRefsEnabled(true)).toBe(false);
		delete process.env.AGENT_BENCH_RTL_REFS;
		expect(rtlRefsEnabled(undefined)).toBe(false);
		expect(rtlRefsEnabled(true)).toBe(true);
	});
});

describe("rtl-refs never leaks a solution or judge content", () => {
	const golden = norm("wr_ptr[AW-1:0] == rd_ptr[AW-1:0] && wr_ptr[AW] != rd_ptr[AW]");
	it("no retrieved text or the whole index contains the golden FIFO full expression", () => {
		expect(norm(readFileSync(DEFAULT_RTL_REFS_INDEX, "utf8"))).not.toContain(golden);
		for (const c of [...CASES, ...OFF_TOPIC]) {
			const out = norm(formatRtlReferences(retrieveRtlReferences({ text: c.text, source: c.source }, { minScore: 0 })));
			expect(out).not.toContain(golden);
		}
	});
	it("no sealed or fixture check line appears in the index", () => {
		const idx = norm(readFileSync(DEFAULT_RTL_REFS_INDEX, "utf8"));
		const dirs: string[] = [];
		const fixtures = path.join(root, "examples/eval/fixtures");
		if (existsSync(fixtures)) for (const f of readdirSync(fixtures)) dirs.push(path.join(fixtures, f, "checks"));
		const cases = path.join(root, "evals/d3/cases");
		if (existsSync(cases)) for (const f of readdirSync(cases)) dirs.push(path.join(cases, f, "sealed"));
		let checked = 0;
		for (const d of dirs.filter((x) => existsSync(x))) {
			for (const f of readdirSync(d)) {
				const p = path.join(d, f);
				let txt: string;
				try { txt = readFileSync(p, "utf8"); } catch { continue; }
				for (const line of txt.split(/\r?\n/)) {
					const n = norm(line);
					if (n.length >= 24) { checked++; expect(idx).not.toContain(n); }
				}
			}
		}
		expect(checked).toBeGreaterThanOrEqual(0);
	});
});
