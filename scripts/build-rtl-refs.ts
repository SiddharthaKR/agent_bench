/**
 * Builds library/rtl-refs/index.json from the curated spec below and the pinned common_cells sources in
 * library/rtl-refs/src/. Excerpts are copied verbatim by line range, so the index cannot drift from the sources.
 * Run: node --experimental-strip-types scripts/build-rtl-refs.ts   (or npx tsx). Offline; no network.
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../library/rtl-refs");
const SHA = "7bc4cf929b4140a340bc485cd39cb821e8fac9ed";
const LICENSE = "Solderpad Hardware License v0.51 (SHL-0.51)";
const REPO = "https://github.com/pulp-platform/common_cells";

type Range = [number, number, string];
interface Spec {
	id: string; module: string; file: string;
	interface: string; parameters: string; dependencies: string; summary: string; applies: string; notApplies: string;
	tags: { clocking: string; reset: string; handshake: string; depths: string; conventions: string };
	keywords: string; excerpts: Range[];
}
const spec: Spec[] = [
	{
		id: "fifo_v3", module: "cc_fifo (formerly fifo_v3)", file: "cc_fifo.sv",
		interface: "clk_i, rst_ni, clr_i, flush_i, full_o, empty_o, usage_o, data_i, push_i, data_o, pop_i",
		parameters: "FallThrough, DataWidth, Depth (arbitrary, 0 = pass-through), data_t",
		dependencies: "cc_pkg (cnt_width, idx_width), registers.svh, assertions.svh",
		summary: "Single-clock FIFO with separate read and write pointers plus a status counter. full and empty are derived from the status counter, not from comparing pointers. Pointers wrap to zero at Depth-1, so any depth works. When push and pop happen in the same cycle the counter holds its value.",
		applies: "Single-clock FIFO or queue with push/pop, full/empty flags and a stored-element count; any depth including non-power-of-two.",
		notApplies: "Two clock domains (see cdc_fifo_gray); pure valid/ready pipeline stages with no storage depth.",
		tags: { clocking: "sync", reset: "rst_ni async active-low, clr_i sync clear", handshake: "push_i/pop_i with full_o/empty_o (caller must not push when full)", depths: "any depth, Depth=0 pass-through", conventions: "always_comb next-state, _n/_q suffixes, FF macros" },
		keywords: "fifo queue full empty push pop count usage status_cnt pointer wr_ptr rd_ptr wptr rptr write_pointer read_pointer wrap depth simultaneous level stored occupancy overflow underflow",
		excerpts: [[61, 62, "full and empty come from the stored-element count"], [84, 89, "pointer wraps at Depth-1; count increments on push"], [104, 106, "simultaneous push and pop keeps the count"]],
	},
	{
		id: "cdc_fifo_gray", module: "cc_cdc_fifo_gray", file: "cc_cdc_fifo_gray.sv",
		interface: "src_clk_i, src_rst_ni, src_data_i, src_valid_i, src_ready_o, dst_clk_i, dst_rst_ni, dst_data_o, dst_valid_o, dst_ready_i",
		parameters: "Width, data_t, LogDepth (depth = 2**LogDepth), SyncStages (>= 2)",
		dependencies: "tc_sync, cc_gray_to_binary, cc_binary_to_gray",
		summary: "FIFO between two clock domains. Pointers are one bit wider than the address; with the extra bit equal the FIFO is empty, with only the extra bit different it is full. Pointers cross domains Gray-coded through multi-flop synchronizers, so the full flag is pessimistic.",
		applies: "FIFO with distinct write and read clocks, or any FIFO whose full/empty must be decided with an extra pointer MSB and a power-of-two depth.",
		notApplies: "Single-clock FIFOs where a status counter is simpler; non-power-of-two depths.",
		tags: { clocking: "async (two clocks)", reset: "src_rst_ni and dst_rst_ni, async active-low", handshake: "valid/ready on both sides", depths: "power-of-two only (2**LogDepth)", conventions: "_i/_o ports, (* async *) attributes" },
		keywords: "cdc clock domain crossing async asynchronous gray pointer extra msb wrap full empty fifo two clock synchronizer metastability wptr rptr power-of-two depth",
		excerpts: [[348, 352, "extra pointer MSB distinguishes full from empty"], [339, 343, "pointer increment in binary, stored as Gray"]],
	},
	{
		id: "stream_register", module: "cc_stream_register", file: "cc_stream_register.sv",
		interface: "clk_i, rst_ni, clr_i, valid_i, ready_o, data_i, valid_o, ready_i, data_o",
		parameters: "data_t", dependencies: "registers.svh",
		summary: "One-entry pipeline register with valid/ready. Input is ready when the output is not valid or the output is being accepted. The data register only loads when the input handshake fires, so data is held steady while the consumer is not ready.",
		applies: "Pipeline stage or skid-free register slice on a valid/ready stream; data lost or changed under backpressure.",
		notApplies: "Needs full-throughput decoupling of ready paths (see spill_register); multi-entry buffering (see fifo_v3).",
		tags: { clocking: "sync", reset: "rst_ni async active-low, clr_i sync clear", handshake: "valid/ready, ready_o depends combinationally on ready_i", depths: "1 entry", conventions: "_i/_o ports, load-enable flip-flops" },
		keywords: "valid ready handshake pipeline register backpressure stall stream data lost hold stable accepted slice stage skid",
		excerpts: [[33, 37, "ready when empty or draining; load only on handshake"]],
	},
	{
		id: "spill_register", module: "cc_spill_register_flushable (cc_spill_register wraps it)", file: "cc_spill_register_flushable.sv",
		interface: "clk_i, rst_ni, clr_i, valid_i, flush_i, ready_o, data_i, valid_o, ready_i, data_o",
		parameters: "data_t, Bypass", dependencies: "registers.svh, assertions.svh",
		summary: "Two-entry (A and B) register that cuts both valid and ready combinational paths. A fills on an input handshake; when A drains while the consumer is not ready the data spills into B. Output prefers B so order is preserved and nothing is dropped under backpressure.",
		applies: "Valid/ready pipeline needing a full register slice with no combinational ready path, or a stall that previously dropped or reordered beats.",
		notApplies: "Single-entry slice is enough (see stream_register); deeper buffering (see fifo_v3).",
		tags: { clocking: "sync", reset: "rst_ni async active-low, clr_i sync clear", handshake: "valid/ready, no combinational path from ready_i to ready_o", depths: "2 entries", conventions: "always-assign style, a_/b_ prefixes" },
		keywords: "spill register valid ready handshake backpressure stall pipeline two entry skid buffer data lost order flush stage",
		excerpts: [[60, 67, "A drains into B when the consumer stalls"], [72, 78, "ready, valid and output select from A/B occupancy"]],
	},
	{
		id: "rr_arb_tree", module: "cc_rr_arb_tree", file: "cc_rr_arb_tree.sv",
		interface: "clk_i, rst_ni, flush_i, rr_i, req_i[NumIn], gnt_o[NumIn], data_i, req_o, gnt_i, data_o, idx_o",
		parameters: "NumIn, DataType, ExtPrio, AxiVldRdy, LockIn, FairArb", dependencies: "cc_lzc, registers.svh",
		summary: "Round-robin arbiter. The state rr_q holds the highest-priority input and only advances when a grant is accepted (req_o and gnt_i). Requests are masked into those above and at or below the pointer, and the first of the upper set wins, else the first of the lower set. Optionally the winner is locked until accepted.",
		applies: "Arbiter, grant rotation, starvation or fairness problems; priority pointer that must move only on an accepted grant.",
		notApplies: "Fixed-priority selection; non-arbitration muxes.",
		tags: { clocking: "sync", reset: "rst_ni async active-low", handshake: "req/gnt with optional valid/ready semantics and LockIn", depths: "NumIn any", conventions: "FFARNC macros, generate trees" },
		keywords: "arbiter arbitration round robin rr grant gnt req request priority pointer rotate fairness starvation mask lock",
		excerpts: [[205, 205, "pointer advances only on accepted grant"], [181, 182, "mask requests above or at/below the pointer"]],
	},
	{
		id: "lzc", module: "cc_lzc", file: "cc_lzc.sv",
		interface: "in_i[Width], cnt_o[CntWidth], empty_o", parameters: "Width (>=1), Mode (leading or trailing zero count)", dependencies: "cc_pkg::idx_width",
		summary: "Counts leading or trailing zeros using a binary tree of selects. cnt_o is only meaningful when empty_o is low; for an all-zero input empty_o flags it. Leading mode flips the vector and reuses the trailing implementation. Output width is clog2(Width), with Width=1 special-cased.",
		applies: "Leading or trailing zero count, priority encoder, find-first-set; wrong count at all-zero or single-bit inputs.",
		notApplies: "Population count; arithmetic counters.",
		tags: { clocking: "combinational", reset: "none", handshake: "none", depths: "Width any >= 1", conventions: "generate tree, idx_width output sizing" },
		keywords: "lzc leading zero count trailing priority encoder find first set clz ctz empty all zero width clog2 encoder",
		excerpts: [[98, 99, "count from the tree root; empty flags all-zero input"], [37, 38, "degenerate Width=1 case"]],
	},
	{
		id: "delta_counter", module: "cc_delta_counter", file: "cc_delta_counter.sv",
		interface: "clk_i, rst_ni, clr_i, en_i, load_i, down_i, delta_i, d_i, q_o, overflow_o", parameters: "Width, StickyOverflow", dependencies: "registers.svh",
		summary: "Up/down counter with a programmable step. It keeps one extra internal bit so overflow or underflow shows up in the MSB, or in a sticky flag. Load has priority over enable; clear is synchronous and resets the count.",
		applies: "Up/down counter, enable/load priority, overflow or wrap flag, step size; counter flag wrong at the limit.",
		notApplies: "Fixed-priority arbiters; FIFO status counts (see fifo_v3).",
		tags: { clocking: "sync", reset: "rst_ni async active-low, clr_i sync clear", handshake: "none", depths: "Width any", conventions: "counter_q/counter_d, always_comb next-state" },
		keywords: "counter count up down delta step overflow underflow wrap saturate enable load clear msb carry extra bit width rollover terminal",
		excerpts: [[49, 53, "overflow from the extra MSB; output drops it"], [56, 66, "load has priority over enable"]],
	},
	{
		id: "counter", module: "cc_counter", file: "cc_counter.sv",
		interface: "clk_i, rst_ni, clr_i, en_i, load_i, down_i, d_i, q_o, overflow_o", parameters: "Width, StickyOverflow", dependencies: "cc_delta_counter",
		summary: "Plain up/down counter that wraps cc_delta_counter with a delta of one. The same enable, load, clear and overflow behavior applies.",
		applies: "Simple up/down counter with load and overflow flag.", notApplies: "Variable-step counting (see delta_counter).",
		tags: { clocking: "sync", reset: "rst_ni async active-low, clr_i sync clear", handshake: "none", depths: "Width any", conventions: "wrapper module" },
		keywords: "counter count up down load enable overflow wrap rollover increment decrement",
		excerpts: [[36, 39, "delta of one wrapped around the delta counter"]],
	},
	{
		id: "max_counter", module: "cc_max_counter", file: "cc_max_counter.sv",
		interface: "clk_i, rst_ni, clr_i, clr_cnt_i, clr_max_i, en_i, load_i, down_i, delta_i, d_i, q_o, max_o, overflow_o, overflow_max_o", parameters: "Width", dependencies: "cc_delta_counter",
		summary: "Counter that remembers its highest value. The maximum updates only when the live count exceeds it, and a dedicated clear resets just the maximum. The reported max is bypassed combinationally so it is current in the same cycle.",
		applies: "High-water mark, peak occupancy tracking.", notApplies: "Plain counting.",
		tags: { clocking: "sync", reset: "rst_ni async active-low, separate sync clears", handshake: "none", depths: "Width any", conventions: "max_q/max_d" },
		keywords: "maximum max high water mark peak counter track occupancy clear",
		excerpts: [[56, 65, "maximum updated only when exceeded"]],
	},
	{
		id: "sync", module: "sync (deprecated wrapper of tc_sync)", file: "sync.sv",
		interface: "clk_i, rst_ni, serial_i, serial_o", parameters: "STAGES (default 2), ResetValue", dependencies: "tc_sync (tech_cells_generic)",
		summary: "Multi-flop synchronizer for a single-bit asynchronous signal into the local clock. At least two stages are used so metastability resolves; reset has a defined value. Only single-bit or Gray-coded values should cross this way.",
		applies: "Single-bit signal crossing clock domains, async input synchronization, reset synchronization.",
		notApplies: "Multi-bit buses (use Gray code or a handshake); simulation alone cannot certify CDC safety.",
		tags: { clocking: "async to sync", reset: "rst_ni async active-low", handshake: "none", depths: "STAGES >= 2", conventions: "deprecated alias, tc_sync is the primitive" },
		keywords: "synchronizer synchroniser sync cdc metastability double flop two stage async asynchronous input reset crossing clock domain single bit",
		excerpts: [[6, 12, "stage count and reset value parameters"]],
	},
	{
		id: "sync_wedge", module: "cc_sync_wedge", file: "cc_sync_wedge.sv",
		interface: "clk_i, rst_ni, serial_i, r_edge_o, f_edge_o, serial_o", parameters: "Stages", dependencies: "tc_sync",
		summary: "Synchronizes a signal and then detects its rising and falling edges by comparing the synchronized value with a one-cycle delayed copy. Edges are one-cycle pulses.",
		applies: "Edge detection on an asynchronous input after synchronization.", notApplies: "Already synchronous signals.",
		tags: { clocking: "async to sync", reset: "rst_ni async active-low", handshake: "none", depths: "Stages >= 2", conventions: "edge pulses from delayed copy" },
		keywords: "edge detect rising falling pulse synchronizer sync async input cdc one cycle",
		excerpts: [[27, 29, "edges from synchronized value versus delayed copy"]],
	},
];

interface Principle { id: string; title: string; applies: string; text: string; keywords: string; provenance: string[] }
const principles: Principle[] = [
	{ id: "p-width-wrap", title: "Pointer arithmetic: width and wrap", applies: "A pointer or count compared after subtraction or addition that can wrap or exceed its width.",
		text: "Decide each comparison in a known width. A subtraction of N-bit pointers inside a wider context is evaluated at the wider width, so the modular result is lost and the flag can be wrong after wrap. Keep the result in the pointer width, or use an extra pointer MSB or a separate count so full and empty never depend on a widened difference.",
		keywords: "width widen sizing expression context truncation subtraction pointer wrap compare 32-bit unsigned full empty ptr wr_ptr rd_ptr after wrap modular wraparound mismatch",
		provenance: ["cc_cdc_fifo_gray.sv#L348-352", "cc_fifo.sv#L84-89"] },
	{ id: "p-sizing", title: "Expression sizing and signedness", applies: "Mixed-width, signed/unsigned or parameter-sized arithmetic in comparisons and assignments.",
		text: "Operand widths are set by the widest operand in the whole expression, and any unsigned operand makes it unsigned. Size literals and constants explicitly (1'b1, a width cast), keep intermediates at the intended width, and avoid mixing signed and unsigned operands in one comparison unless the extension is intended.",
		keywords: "expression size sizing width signed unsigned signedness cast literal truncation extension mixed comparison parameter clog2 overflow wrap",
		provenance: ["cc_delta_counter.sv#L30-69", "cc_lzc.sv#L98-99"] },
	{ id: "p-fifo-invariants", title: "FIFO invariants and simultaneous push/pop", applies: "FIFO flags or occupancy wrong when push and pop overlap, or at full and empty.",
		text: "Occupancy changes by +1 on an accepted push, -1 on an accepted pop, and 0 when both are accepted in the same cycle. Accept push only when not full and pop only when not empty, then update the single count (or pointers) once from the combined case. Full and empty derive from that one source of truth.",
		keywords: "fifo invariant occupancy count push pop simultaneous same cycle full empty stored level accepted underflow overflow flags",
		provenance: ["cc_fifo.sv#L61-62", "cc_fifo.sv#L104-106"] },
	{ id: "p-nba-one-update", title: "Nonblocking assignments: one update per register per cycle", applies: "The same register is assigned in separate branches or blocks within a clock edge.",
		text: "With nonblocking assignments the last assignment executed in a clocked block wins, and a register driven from two always blocks is a conflict. Compute the next value once from all events (for example count + push - pop) and assign it once, instead of separate if-blocks that each overwrite the register.",
		keywords: "nonblocking assignment nba last wins overwrite two blocks multiple driver count update split if simultaneous register next-state always_ff always_comb priority",
		provenance: ["cc_fifo.sv#L67-117", "cc_fifo.sv#L122-124"] },
	{ id: "p-counters", title: "Counters: overflow, enable and load priority", applies: "Counter flags, rollover, load/enable overlap, terminal count off by one.",
		text: "State the priority between clear, load and enable once and keep it in a single next-state block. Detect overflow from an extra carry bit or a comparison against the limit before the add. Decide whether the counter wraps, saturates or flags, and test the boundary value and one past it.",
		keywords: "counter overflow underflow rollover wrap terminal count enable load clear priority extra bit carry limit boundary off by one saturate",
		provenance: ["cc_delta_counter.sv#L49-67"] },
	{ id: "p-reset", title: "Reset convention and release", applies: "Reset polarity, async versus sync reset, state after reset, registers missing reset.",
		text: "Follow the project's reset polarity and style: this library uses asynchronous active-low rst_ni with a separate synchronous clear. Every state register that affects outputs needs a defined reset value, and logic reset-released in one domain must be synchronized before use in another. Never infer polarity from the signal name alone.",
		keywords: "reset rst rst_n rst_ni async asynchronous synchronous active low high polarity release clear initial state value synchronizer",
		provenance: ["cc_fifo.sv#L122-126", "sync.sv#L6-12"] },
	{ id: "p-ready-valid", title: "Ready/valid: hold until accepted, no combinational loops", applies: "Data or valid dropped, changed or duplicated under backpressure on a valid/ready interface.",
		text: "A transfer happens only when valid and ready are both high. Once valid is asserted, data and valid must hold until accepted. Load storage only on an accepted input handshake and release it only on an accepted output handshake. Do not make ready depend combinationally on valid in a way that forms a loop through the neighbor.",
		keywords: "ready valid handshake backpressure stall hold stable accepted drop lose lost duplicate protocol combinational loop pipeline stream data",
		provenance: ["cc_stream_register.sv#L33-37", "cc_spill_register_flushable.sv#L60-78"] },
];

function lines(file: string): string[] { return readFileSync(path.join(root, "src", file), "utf8").split(/\r?\n/); }
function short(): string { return SHA.slice(0, 7); }

const entries = spec.map((s) => {
	const src = lines(s.file);
	return {
		kind: "module", id: s.id, module: s.module, file: `src/${s.file}`, sha: SHA, license: LICENSE,
		url: `${REPO}/blob/${SHA}/src/${s.file}`,
		interface: s.interface, parameters: s.parameters, dependencies: s.dependencies, summary: s.summary,
		applies: s.applies, notApplies: s.notApplies, tags: s.tags, keywords: s.keywords,
		excerpts: s.excerpts.map(([a, b, note]) => {
			if (b - a + 1 > 12) throw new Error(`${s.id} excerpt ${a}-${b} exceeds 12 lines`);
			return { start: a, end: b, note, text: src.slice(a - 1, b).join("\n") };
		}),
	};
});
const principleEntries = principles.map((p) => ({ kind: "principle", id: p.id, title: p.title, applies: p.applies, text: p.text, keywords: p.keywords, provenance: p.provenance, license: LICENSE }));
const index = {
	repository: REPO, sha: SHA, shortSha: short(), license: LICENSE, licenseFile: "LICENSE",
	note: "Selective reference index. Sources are verbatim copies under src/. Upstream renamed fifo_v3 to cc_fifo.",
	entries, principles: principleEntries,
};
writeFileSync(path.join(root, "index.json"), JSON.stringify(index, null, 1) + "\n");
console.log(`wrote index.json: ${entries.length} modules, ${principleEntries.length} principles`);
