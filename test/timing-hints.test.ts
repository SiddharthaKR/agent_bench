import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { vcdClockPeriodNs } from "../src/wave/failure.ts";
import { parseMismatches, timingHint, timingVerdict } from "../src/error-library/timing.ts";
import { commandSimHints } from "../src/tools/sim_hints.ts";

const rows = (pairs: [number | string, number | string][], signal = "q") => pairs.map(([exp, got], i) => `time ${85 + i * 10} ns: ${signal} expected ${exp}, got ${got}`);

/** Rows on consecutive clock edges: explicit cycle numbers. */
const edges = (pairs: [number | string, number | string][], signal = "q", first = 5) => pairs.map(([exp, got], i) => `cycle ${first + i}: ${signal} expected ${exp}, got ${got}`);
/** Rows at a 10 ns clock, one per edge, or with gaps. */
const timed = (times: number[], pairs: [number | string, number | string][], signal = "q") => pairs.map(([exp, got], i) => `time ${times[i]} ns: ${signal} expected ${exp}, got ${got}`);

describe("parseMismatches", () => {
	it("reads the common bench formats with optional time and signal", () => {
		const found = parseMismatches([
			"ERROR: tb.sv:9: time 85 ns: count expected 1, got 0 (button=1)",
			"Mismatch @ 120 q expected 4'h5 got 4'h4",
			"t=130 exp=7 got=6",
			"FAIL a got 12 wanted 22",
			"at 150ns out expected 0x0A but got 0x0b",
			"expected 3, got 3",
		]);
		expect(found).toEqual([
			{ expected: "1", got: "0", signal: "count", time: 85, unit: "ns" },
			{ expected: "5", got: "4", signal: "q", time: 120 },
			{ expected: "7", got: "6", signal: "", time: 130 },
			{ expected: "22", got: "12", signal: "a" },
			{ expected: "10", got: "11", signal: "out", time: 150, unit: "ns" },
		]);
	});
});

describe("timingVerdict", () => {
	it("claims a cycle distance only from consecutive edges, cycle numbers or waveform evidence", () => {
		expect(timingVerdict(edges([[1, 0], [2, 1], [3, 2], [4, 3]]))).toMatchObject({ kind: "late", cycles: 1, basis: "cycle-numbers" });
		expect(timingVerdict(edges([[1, 0], [2, 9], [3, 1], [4, 2], [5, 3]]))).toMatchObject({ kind: "late", cycles: 2, basis: "cycle-numbers" });
		// Consecutive 10 ns stamps are consecutive edges only when the clock period is known from the waveform.
		const stamped = timed([85, 95, 105, 115], [[1, 0], [2, 1], [3, 2], [4, 3]]);
		expect(timingVerdict(stamped, { clockPeriodNs: 10 })).toMatchObject({ kind: "late", cycles: 1, basis: "waveform" });
		expect(timingVerdict(stamped)).toMatchObject({ kind: "late", rowShift: 1 });
		expect((timingVerdict(stamped) as { cycles?: number }).cycles).toBeUndefined();
	});
	it("does not claim a cycle distance from sparse rows", () => {
		const sparse = rows([[1, 0], [2, 1], [3, 2], [4, 3]]);
		const verdict = timingVerdict(sparse);
		expect(verdict).toMatchObject({ kind: "late", rowShift: 1 });
		expect((verdict as { cycles?: number }).cycles).toBeUndefined();
		// The same rows are not consecutive for a known 10 ns clock when they are 3 edges apart.
		expect((timingVerdict(timed([85, 115, 145, 175], [[1, 0], [2, 1], [3, 2], [4, 3]]), { clockPeriodNs: 10 }) as { cycles?: number }).cycles).toBeUndefined();
		// Irregular explicit cycle numbers.
		const irregular = ["cycle 5: q expected 1, got 0", "cycle 6: q expected 2, got 1", "cycle 9: q expected 3, got 2", "cycle 10: q expected 4, got 3"];
		expect((timingVerdict(irregular) as { cycles?: number }).cycles).toBeUndefined();
	});
	it("finds an output early by one clock only with consecutive evidence", () => {
		expect(timingVerdict(edges([[1, 2], [2, 3], [3, 4], [4, 5]]))).toMatchObject({ kind: "early", cycles: 1 });
		expect((timingVerdict(rows([[1, 2], [2, 3], [3, 4], [4, 5]])) as { cycles?: number }).cycles).toBeUndefined();
		expect(timingVerdict(rows([[1, 2], [2, 3], [3, 4], [4, 5]]))).toMatchObject({ kind: "early", rowShift: 1 });
	});
	it("finds an output stuck at the reset value only from repeated results", () => {
		expect(timingVerdict(rows([[1, 0], [1, 0], [2, 0]]))).toMatchObject({ kind: "stuck", value: "0" });
		// REL3-A6: one wrong value is not "every result": the entry's own cause needs repeated results while the
		// expected values change. In l-oss9 one "full expected 1 observed 0" drew "every result is 0 … never updates".
		expect(timingVerdict(rows([[5, 0]]))).toBeUndefined();
		expect(timingVerdict(rows([[5, 3]]))).toBeUndefined();
		// A scoreboard and an independent monitor can name the same failure using different cycle origins.
		expect(timingVerdict(["random cycle 301: flag expected 1 observed 0", "cycle 304: flag expected 1 observed 0"])).toBeUndefined();
	});
	it("gives no stuck hint for the single l-oss9 scoreboard mismatch", () => {
		const out = ["hw/tb/tb_sync_fifo_scoreboard.sv:24: FAIL: random cycle 301: full expected 1 observed 0", "FAIL: tb_sync_fifo_scoreboard: the bench reported a failure"];
		expect(timingHint(out)).toBeUndefined();
		expect(commandSimHints(out, out, true).join("\n")).not.toMatch(/stuck|every result/);
	});
	it("calls an x or z value unknown, and after reset only with reset evidence", () => {
		expect(timingVerdict(["FAIL q expected 1, got x"])).toMatchObject({ kind: "unknown-value", afterReset: false });
		expect(timingVerdict(["after reset: q expected 1, got x"])).toMatchObject({ kind: "unknown-value", afterReset: true });
		expect(timingVerdict(["rst_n=1 q expected 1, got x"])).toMatchObject({ afterReset: true });
		expect(timingVerdict(["FAIL q expected 1, got x"], { resetReleased: true })).toMatchObject({ afterReset: true });
		expect(timingVerdict(["rst=1 q expected 1, got x"])).toMatchObject({ afterReset: false });
		expect(timingVerdict(rows([[1, "4'bxxxx"], [2, 5]]))).toMatchObject({ kind: "unknown-value" });
		expect(timingVerdict(["q expected 15, got 0xff"])).toBeUndefined();
	});
	it("gives no verdict for unrelated mismatches or a correct design", () => {
		expect(timingVerdict(rows([[1, 7], [2, 9], [3, 5], [4, 12], [5, 8]]))).toBeUndefined();
		expect(timingVerdict(rows([[1, 2], [2, 3]]))).toBeUndefined();
		expect(timingVerdict(["no values here", "ERROR something broke"])).toBeUndefined();
		expect(timingHint(["PRESS_COUNTER_PASS", "expected 3, got 3"])).toBeUndefined();
	});
	it("judges signals separately", () => {
		const mixed = [...edges([[1, 0], [2, 1], [3, 2]], "a"), ...edges([[9, 4]], "b", 20)];
		expect(timingVerdict(mixed)).toMatchObject({ kind: "late", cycles: 1 });
		// Signal a is sampled every other edge: not consecutive.
		const spaced = ["cycle 5: a expected 1, got 0", "cycle 7: a expected 2, got 1", "cycle 9: a expected 3, got 2", "cycle 6: b expected 7, got 7"];
		expect((timingVerdict(spaced) as { cycles?: number }).cycles).toBeUndefined();
	});
});

describe("hint text", () => {
	it("names the cycles for consecutive evidence and reuses the library wording", () => {
		expect(timingHint(edges([[1, 0], [2, 1], [3, 2]]))?.text).toContain("late by 1 clock cycle (");
		expect(timingHint(edges([[1, 0], [2, 1], [3, 2]]))?.text).toContain("Keep one registered stage");
		expect(timingHint(edges([[1, 2], [2, 3], [3, 4]]))?.text).toContain("early by 1 clock cycle");
		expect(timingHint(rows([[1, 0], [2, 0]]))?.text).toContain("every result is 0");
	});
	it("reports sparse rows as an observed pattern with the uncertainty, not as a cycle distance", () => {
		const text = timingHint(rows([[1, 0], [2, 1], [3, 2]]))!.text;
		expect(text).not.toMatch(/\d+ clock cycles?/);
		expect(text).toContain("may be late");
		expect(text).toContain("not shown to be consecutive");
		expect(text).toContain("q expected 1, got 0");
	});
	it("does not claim x after reset without reset evidence", () => {
		expect(timingHint(["q expected 1, got x"])?.text).not.toMatch(/after reset/i);
		expect(timingHint(["q expected 1, got x"])?.text).toContain("not shown");
		expect(timingHint(["after reset: q expected 1, got x"])?.text).toContain("after reset");
	});
	it("is off unless asked and does not repeat the older hints", () => {
		const late = edges([[1, 0], [2, 1], [3, 2]]).map((line) => `FAIL ${line}`);
		expect(commandSimHints(late, late, false)).toEqual([]);
		const on = commandSimHints(late, late, true);
		expect(on).toHaveLength(1);
		expect(on[0]).toContain("late by 1 clock cycle");
	});
});

describe("vcdClockPeriodNs", () => {
	const vcd = (times: number[], extra = "") => ["$timescale 1ns $end", "$scope module tb $end", "$var wire 1 ! clk $end", extra, "$upscope $end", "$enddefinitions $end", "#0", "0!", ...times.flatMap((time) => [`#${time}`, "1!", `#${time + 5}`, "0!"])].join(String.fromCharCode(10)) + String.fromCharCode(10);
	const read = async (text: string) => {
		const dir = await mkdtemp(join(tmpdir(), "vcd-period-"));
		try { await writeFile(join(dir, "a.vcd"), text); return await vcdClockPeriodNs(dir, "a.vcd"); } finally { await rm(dir, { recursive: true, force: true }); }
	};
	it("reads an even clock period and abstains otherwise", async () => {
		expect(await read(vcd([5, 15, 25, 35]))).toBe(10);
		expect(await read(vcd([5, 15, 30, 35]))).toBeUndefined();
		expect(await read(vcd([5, 15]))).toBeUndefined();
		expect(await read(vcd([5, 15, 25], "$var wire 1 # sys_clk $end"))).toBeUndefined();
	});
});
