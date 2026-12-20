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

// D4 selection audit: offline acceptance matrix (anonymized, renamed RTL; no case IDs or fixture text).
describe("rtl-refs D4 structured applicability (EN/JA)", () => {
	const idx = JSON.parse(readFileSync(DEFAULT_RTL_REFS_INDEX, "utf8"));
	const moduleIds = new Set<string>(idx.entries.map((e: { id: string }) => e.id));
	const hdr = (body: string, ports: string) => `module m #(parameter int SLOTS = 8, parameter int DW = 8) (\n\tinput logic clk, input logic rst,\n${ports}\n);\n${body}\nendmodule\n`;
	const fifoPorts = "\tinput logic do_wr, input logic do_rd, input logic [DW-1:0] din,\n\toutput logic [DW-1:0] dout, output logic is_full, output logic is_empty";
	const raceSrc = hdr(`\tlocalparam int A = $clog2(SLOTS);\n\tlogic [DW-1:0] store [SLOTS];\n\tlogic [A-1:0] head, tail;\n\tlogic [A:0] occ;\n\tassign is_empty = (occ == 0);\n\tassign is_full = occ == (A+1)'(SLOTS);\n\tassign dout = store[tail];\n\talways_ff @(posedge clk) begin\n\t\tif (rst) begin head <= '0; tail <= '0; occ <= '0; end\n\t\telse begin\n\t\t\tif (do_wr && !is_full) begin store[head] <= din; head <= head + 1'b1; end\n\t\t\tif (do_rd && !is_empty) tail <= tail + 1'b1;\n\t\t\tif (do_wr && !is_full) occ <= occ + 1'b1;\n\t\t\tif (do_rd && !is_empty) occ <= occ - 1'b1;\n\t\tend\n\tend`, fifoPorts);
	const raceLines = "if (do_wr && !is_full) occ <= occ + 1'b1;\n\t\t\tif (do_rd && !is_empty) occ <= occ - 1'b1;";
	const exclusiveElse = raceSrc.replace(raceLines, "if (do_wr && !do_rd) occ <= occ + 1'b1;\n\t\t\telse if (do_rd && !do_wr) occ <= occ - 1'b1;");
	const exclusiveSiblings = raceSrc.replace(raceLines, "if (do_wr && !do_rd) occ <= occ + 1'b1;\n\t\t\tif (do_rd && !do_wr) occ <= occ - 1'b1;");
	const wrapSrc = hdr(`\tlocalparam int A = $clog2(SLOTS);\n\tlogic [DW-1:0] store [SLOTS];\n\tlogic [A:0] head, tail;\n\tassign is_empty = head == tail;\n\tassign is_full = (head - tail) == SLOTS;\n\tassign dout = store[tail[A-1:0]];\n\talways_ff @(posedge clk) begin\n\t\tif (rst) begin head <= '0; tail <= '0; end\n\t\telse begin\n\t\t\tif (do_wr && !is_full) begin store[head[A-1:0]] <= din; head <= head + 1'b1; end\n\t\t\tif (do_rd && !is_empty) tail <= tail + 1'b1;\n\t\tend\n\tend`, fifoPorts);
	const renamedWrapSrc = wrapSrc.replaceAll("head", "wr_idx").replaceAll("tail", "rd_idx").replace("(wr_idx - rd_idx) == SLOTS", "(wr_idx - rd_idx) >= SLOTS - 1");
	const singleSrc = hdr(`\tlocalparam int A = $clog2(SLOTS);\n\tlogic [DW-1:0] store [SLOTS];\n\tlogic [A-1:0] head, tail;\n\tlogic [A:0] occ;\n\tassign is_empty = (occ == 0);\n\tassign is_full = occ == (A+1)'(SLOTS - 1);\n\tassign dout = store[tail];\n\talways_ff @(posedge clk) begin\n\t\tif (rst) begin head <= '0; tail <= '0; occ <= '0; end\n\t\telse begin\n\t\t\tif (do_wr && !is_full) begin store[head] <= din; head <= head + 1'b1; end\n\t\t\tif (do_rd && !is_empty) tail <= tail + 1'b1;\n\t\t\tcase ({do_wr && !is_full, do_rd && !is_empty})\n\t\t\t\t2'b10: occ <= occ + 1'b1;\n\t\t\t\t2'b01: occ <= occ - 1'b1;\n\t\t\t\tdefault: ;\n\t\t\tendcase\n\t\tend\n\tend`, fifoPorts);
	const npo2Src = singleSrc.replace("parameter int SLOTS = 8", "parameter int SLOTS = 12");
	const unrelatedClockSrc = singleSrc.replace("input logic clk, input logic rst,", "input logic clk, input logic rst, input logic aux_clk,").replace("endmodule", "always_ff @(posedge aux_clk) begin unused_state <= ~unused_state; end\nendmodule");
	const posedgeResetSrc = singleSrc.replace("always_ff @(posedge clk)", "always_ff @(posedge clk or posedge rst)");
	const cdcSrc = `module x (input logic wclk, input logic wrst_n, input logic rclk, input logic rrst_n,\n\tinput logic put, input logic [7:0] wdat, output logic wfull, input logic take, output logic [7:0] rdat, output logic rempty);\n\tlogic [7:0] ram [16];\n\tlogic [4:0] wbin, rbin, wgray, rgray, rgray_w1, rgray_w2, wgray_r1, wgray_r2;\n\talways_ff @(posedge wclk or negedge wrst_n) begin\n\t\tif (!wrst_n) begin wbin <= '0; wgray <= '0; end\n\t\telse if (put && !wfull) begin ram[wbin[3:0]] <= wdat; wbin <= wbin + 1'b1; wgray <= (wbin + 1'b1) ^ ((wbin + 1'b1) >> 1); end\n\tend\n\talways_ff @(posedge rclk or negedge rrst_n) begin\n\t\tif (!rrst_n) begin rbin <= '0; rgray <= '0; end\n\t\telse if (take && !rempty) begin rbin <= rbin + 1'b1; rgray <= (rbin + 1'b1) ^ ((rbin + 1'b1) >> 1); end\n\tend\n\talways_ff @(posedge wclk) begin rgray_w1 <= rgray; rgray_w2 <= rgray_w1; end\n\talways_ff @(posedge rclk) begin wgray_r1 <= wgray; wgray_r2 <= wgray_r1; end\n\tassign wfull = wgray == {~rgray_w2[4:3], rgray_w2[2:0]};\n\tassign rempty = rgray == wgray_r2;\n\tassign rdat = ram[rbin[3:0]];\nendmodule\n`;
	const rvSrc = `module st (input logic clk, input logic rst, input logic up_vld, output logic up_rdy, input logic [7:0] up_dat,\n\toutput logic dn_vld, input logic dn_rdy, output logic [7:0] dn_dat);\n\tassign up_rdy = 1'b1;\n\talways_ff @(posedge clk) begin\n\t\tif (rst) dn_vld <= 1'b0;\n\t\telse begin dn_vld <= up_vld; dn_dat <= up_dat; end\n\tend\nendmodule\n`;
	const pwmSrc = `module pwm (input logic clk, input logic rst, input logic [7:0] duty, output logic wave);\n\tlogic [7:0] phase;\n\talways_ff @(posedge clk) begin\n\t\tif (rst) phase <= '0; else phase <= phase + 1'b1;\n\tend\n\tassign wave = phase < duty;\nendmodule\n`;
	const fail = (sig: string, exp: string, obs: string) => `FAIL: cycle 41: ${sig} expected ${exp} observed ${obs}`;

	interface Row { name: string; lang: "en" | "ja"; mode: "diag" | "report"; text: string; source?: string; first?: string; forbidden: string[]; none?: boolean; modulesForbidden?: boolean }
	const rows: Row[] = [];
	const both = (name: string, en: string, ja: string, diag: string | undefined, r: Omit<Row, "name" | "lang" | "mode" | "text">) => {
		rows.push({ name, lang: "en", mode: "diag", text: diag ? `${en}\n${diag}` : en, ...r });
		rows.push({ name, lang: "ja", mode: "diag", text: diag ? `${ja}\n${diag}` : ja, ...r });
		if (diag) rows.push({ name, lang: "ja", mode: "report", text: ja, ...r });
	};
	both("competing NBAs on a renamed count", "After a cycle that reads and writes together the FIFO reports is_empty while words are still stored.", "読み書きが同じサイクルで起きると、データが残っているのに is_empty になります。",
		fail("is_empty", "0", "1"), { source: raceSrc, first: "p-nba-one-update", forbidden: ["cdc_fifo_gray", "sync"] });
	both("mutually exclusive branches (if/else)", "The FIFO reports is_empty while words are still stored.", "データが残っているのに FIFO が is_empty になります。",
		fail("is_empty", "0", "1"), { source: exclusiveElse, forbidden: ["p-nba-one-update", "cdc_fifo_gray"] });
	both("mutually exclusive sibling conditions", "The FIFO reports is_empty while words are still stored.", "データが残っているのに FIFO が is_empty になります。",
		fail("is_empty", "0", "1"), { source: exclusiveSiblings, forbidden: ["p-nba-one-update", "cdc_fifo_gray"] });
	both("typed pointer arithmetic wrap", "The synchronous FIFO does not raise is_full after the pointers wrap.", "ポインタが一周した後、同期FIFOの is_full が立ちません。",
		fail("is_full", "1", "0"), { source: wrapSrc, first: "p-width-wrap", forbidden: ["cdc_fifo_gray", "sync"] });
	both("renamed vector subtraction compared with capacity", "The synchronous FIFO is_full assertion fails after index wrap.", "インデックスが一周した後、同期 FIFO の is_full 判定が誤ります。",
		fail("is_full", "1", "0"), { source: renamedWrapSrc, first: "p-width-wrap", forbidden: ["cdc_fifo_gray"] });
	both("typed pointers, unrelated failure", "The FIFO returns wrong dout data after reset.", "リセット後に FIFO の dout が誤ったデータを返します。",
		fail("dout", "8'h3c", "8'h00"), { source: wrapSrc, forbidden: ["p-width-wrap", "p-nba-one-update", "cdc_fifo_gray"] });
	both("single-clock FIFO", "The FIFO raises is_full one entry early.", "FIFO の is_full が 1 エントリ早く立ちます。",
		fail("is_full", "0", "1"), { source: singleSrc, forbidden: ["cdc_fifo_gray", "sync", "sync_wedge", "p-nba-one-update", "p-width-wrap"] });
	both("unrelated second clock is not CDC evidence", "The single-clock FIFO raises is_full early.", "単一クロック FIFO の is_full が早く立ちます。",
		fail("is_full", "0", "1"), { source: unrelatedClockSrc, forbidden: ["cdc_fifo_gray"], modulesForbidden: true });
	both("positive reset edge is not a second clock", "The FIFO raises is_full early.", "FIFO の is_full が早く立ちます。",
		fail("is_full", "0", "1"), { source: posedgeResetSrc, forbidden: ["cdc_fifo_gray"] });
	both("true CDC FIFO", "The dual-clock FIFO between the write clock and read clock domains loses words; rempty rises while data is stored.", "書き込みクロックと読み出しクロックのクロックドメイン間の非同期FIFOでワードが失われ、データが残っているのに rempty が立ちます。",
		fail("rempty", "0", "1"), { source: cdcSrc, first: "cdc_fifo_gray", forbidden: ["fifo_v3"] });
	both("non-power-of-two depth, source", "The FIFO with 12 entries raises is_full one entry early.", "12 エントリの FIFO で is_full が 1 エントリ早く立ちます。",
		fail("is_full", "0", "1"), { source: npo2Src, forbidden: ["cdc_fifo_gray"] });
	both("non-power-of-two depth, two clocks, report only", "An asynchronous FIFO with depth 12 between two clock domains raises full early.", "2つのクロック間の非同期FIFO (深さ 12) で full が早く立ちます。",
		undefined, { forbidden: ["cdc_fifo_gray"] });
	both("mixed clock evidence", "The FIFO crosses clock domains and is_full rises early.", "FIFO がクロックドメインをまたぎ、is_full が早く立ちます。",
		fail("is_full", "0", "1"), { source: singleSrc, forbidden: ["cdc_fifo_gray"], modulesForbidden: true });
	both("ready-valid stall", "When dn_rdy is low the stage drops a beat under backpressure; dn_dat changes before it is accepted.", "dn_rdy が Low の間にバックプレッシャでビートが失われ、受け付け前に dn_dat が変化します。",
		fail("dn_dat", "8'h11", "8'h22"), { source: rvSrc, first: "p-ready-valid", forbidden: ["fifo_v3", "cdc_fifo_gray"] });
	both("negative unrelated RTL", "The PWM wave duty is off by one at duty 128.", "duty 128 で PWM の wave のデューティが 1 ずれます。",
		fail("wave", "1", "0"), { source: pwmSrc, forbidden: [], none: true });

	const table: Array<Record<string, string>> = [];
	for (const r of rows) {
		it(`${r.lang}/${r.mode}: ${r.name}`, () => {
			const refs = retrieveRtlReferences({ text: r.text, source: r.source });
			const ids = refs.map((x) => x.id);
			table.push({ case: r.name, lang: r.lang, mode: r.mode, returned: ids.join(",") || "(abstain)" });
			for (const f of r.forbidden) expect(ids).not.toContain(f);
			if (r.none) expect(ids).toEqual([]);
			if (r.modulesForbidden) for (const id of ids) expect(moduleIds.has(id)).toBe(false);
			expect(estimateRtlRefTokens(formatRtlReferences(refs))).toBeLessThanOrEqual(500);
			// Japanese report-only is reported without an expected-first threshold.
			if (r.first && r.mode === "diag") expect(ids[0]).toBe(r.first);
		});
	}
	it("diagnostic-assisted Japanese matches English on the first reference", () => {
		for (const n of new Set(rows.map((r) => r.name))) {
			const en = rows.find((r) => r.name === n && r.lang === "en")!;
			const ja = rows.find((r) => r.name === n && r.lang === "ja" && r.mode === "diag")!;
			expect(retrieveRtlReferences({ text: ja.text, source: ja.source })[0]?.id, n).toBe(retrieveRtlReferences({ text: en.text, source: en.source })[0]?.id);
		}
	});
	it("prints the D4 acceptance table", () => { console.table(table); });

	const raceQ = { text: `The FIFO reports is_empty while words are still stored.\n${fail("is_empty", "0", "1")}`, source: raceSrc };
	it("excludeIds suppresses already delivered references on an unchanged retry; empty or unknown ids are harmless", () => {
		const first = retrieveRtlReferences(raceQ).map((r) => r.id);
		expect(first.length).toBeGreaterThan(0);
		const retry = retrieveRtlReferences(raceQ, { excludeIds: first }).map((r) => r.id);
		for (const id of first) expect(retry).not.toContain(id);
		expect(retrieveRtlReferences(raceQ, { excludeIds: [] }).map((r) => r.id)).toEqual(first);
		expect(retrieveRtlReferences(raceQ, { excludeIds: ["no-such-id"] }).map((r) => r.id)).toEqual(first);
	});
	it("two tasks in sequence: a fresh matching task is eligible again and inherits nothing", () => {
		const a = { text: `The synchronous FIFO does not raise is_full after the pointers wrap.\n${fail("is_full", "1", "0")}`, source: wrapSrc };
		const fresh = retrieveRtlReferences(raceQ);
		retrieveRtlReferences(a, { excludeIds: ["p-nba-one-update"] });
		expect(retrieveRtlReferences(raceQ)).toEqual(fresh);
		expect(fresh[0]?.id).toBe("p-nba-one-update");
	});
	it("a case-based mutually exclusive count update is not an NBA race", () => {
		const refs = retrieveRtlReferences({ text: "When read and write happen together, the FIFO count is wrong.", source: singleSrc });
		expect(refs.map((r) => r.id)).not.toContain("p-nba-one-update");
	});
	it("switch off or index absent returns nothing without throwing, with excludeIds too", () => {
		expect(retrieveRtlReferences(raceQ, { indexPath: path.join(refsDir, "absent.json"), excludeIds: ["x"] })).toEqual([]);
		process.env.AGENT_BENCH_RTL_REFS = "0";
		expect(retrieveRtlReferences(raceQ, { excludeIds: [] })).toEqual([]);
	});
});
