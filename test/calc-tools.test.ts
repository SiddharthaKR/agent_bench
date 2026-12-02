import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { loadAgent } from "../src/agent.ts";
import { realExec } from "../src/tools/index.ts";
import {
	calcCordic,
	calcCrc,
	calcFixed,
	calcNumbers,
	calcSizing,
	goldenCompare,
	CALC_TOOLS,
} from "../src/tools/calc.ts";
import type { ToolContext } from "../src/types.ts";

function makeCtx(workspace: string): ToolContext {
	return {
		workspace,
		exec: realExec,
		commands: { compile: [], simulate: [] },
	};
}

describe("calc_* agent tools validation and line limits", () => {
	it("calc_fixed validates Q format and returns under 40 lines", async () => {
		const ctx = makeCtx(process.cwd());
		const bad = await calcFixed.run({ format: "bad", value: 0.5 }, ctx);
		expect(bad.ok).toBe(false);

		const ok = await calcFixed.run({ format: "Q1.15", value: 0.5 }, ctx);
		expect(ok.ok).toBe(true);
		expect(ok.text).toContain("0x4000");
		expect(ok.text).toContain("Signed decimal: 16384");
		expect(ok.text).toContain("Unsigned decimal: 16384");
		expect(ok.text).toContain("Signed binary: 0b0|100000000000000");
		expect(ok.text).toContain("Unsigned binary: 0b0100000000000000");
		expect(ok.text.split("\n").length).toBeLessThan(40);
	});

	it("calc_cordic validates iterations/width and stays under 40 lines even for 32 iterations", async () => {
		const ctx = makeCtx(process.cwd());
		const bad = await calcCordic.run({ mode: "rotation", angle: 0.5, iterations: 100, width: 16 }, ctx);
		expect(bad.ok).toBe(false);

		const ok = await calcCordic.run({ mode: "rotation", angle: 0.5, iterations: 32, width: 24 }, ctx);
		expect(ok.ok).toBe(true);
		expect(ok.text.split("\n").length).toBeLessThan(40);
	});

	it("calc_crc validates width <= 64, computes preset, and generates Verilog under 40 lines", async () => {
		const ctx = makeCtx(process.cwd());
		const bad = await calcCrc.run({ width: 65, poly: "0x07", input: "123456789" }, ctx);
		expect(bad.ok).toBe(false);

		const ok = await calcCrc.run({ preset: "CRC-32", input: "123456789" }, ctx);
		expect(ok.ok).toBe(true);
		expect(ok.text).toContain("0xCBF43926");
		expect(ok.text.split("\n").length).toBeLessThan(40);

		const hdl = await calcCrc.run({ preset: "CRC-16/MODBUS", input: "123456789", generate_hdl: "true", hdl_lang: "verilog", data_width: 8 }, ctx);
		expect(hdl.ok).toBe(true);
		expect(hdl.text).toContain("module crc_parallel");
		expect(hdl.text.split("\n").length).toBeLessThan(40);
	});

	it("calc_numbers validates width <= 64 and converts values under 40 lines", async () => {
		const ctx = makeCtx(process.cwd());
		const bad = await calcNumbers.run({ value: "0x1", width: 65 }, ctx);
		expect(bad.ok).toBe(false);

		const ok = await calcNumbers.run({ value: "-5", width: 8 }, ctx);
		expect(ok.ok).toBe(true);
		expect(ok.text).toContain("0xFB");
		expect(ok.text.split("\n").length).toBeLessThan(40);

		const sum = await calcNumbers.run({ value: "0xAA", op: "add", rhs: "0xBB", width: 16 }, ctx);
		expect(sum.ok).toBe(true);
		expect(sum.text).toContain("Hex: 0x0165");
		expect(sum.text).toContain("Unsigned: 357");
	});

	it("calc_sizing rejects unknown op and returns under 40 lines", async () => {
		const ctx = makeCtx(process.cwd());
		const bad = await calcSizing.run({ op: "unknown_op" }, ctx);
		expect(bad.ok).toBe(false);

		const ok = await calcSizing.run({ op: "bram", width: 32, depth: 4096 }, ctx);
		expect(ok.ok).toBe(true);
		expect(ok.text).toContain("BRAM36: 4");
		expect(ok.text.split("\n").length).toBeLessThan(40);
	});
});

describe("golden_compare tool", () => {
	it("refuses paths outside the project", async () => {
		const dir = await fs.mkdtemp(path.join(os.tmpdir(), "golden-tool-"));
		try {
			const ctx = makeCtx(dir);
			const res = await goldenCompare.run({ sim_path: "../outside.csv", golden_path: "g.csv", columns: "a" }, ctx);
			expect(res.ok).toBe(false);
			expect(res.text).toContain("outside the project folder");
		} finally {
			await fs.rm(dir, { recursive: true, force: true });
		}
	});

	it("compares two project CSV files and stays under 40 lines", async () => {
		const dir = await fs.mkdtemp(path.join(os.tmpdir(), "golden-tool-"));
		try {
			await fs.writeFile(path.join(dir, "sim.csv"), "t,y\n0,1.0\n1,0.6\n", "utf8");
			await fs.writeFile(path.join(dir, "gold.csv"), "t,y\n0,1.0\n1,0.5\n", "utf8");
			const res = await goldenCompare.run({
				sim_path: "sim.csv",
				golden_path: "gold.csv",
				columns: "y",
				tolerance: 0.01,
			}, makeCtx(dir));
			expect(res.ok).toBe(true);
			expect(res.text).toContain("FAIL");
			expect(res.text.split("\n").length).toBeLessThan(40);
		} finally {
			await fs.rm(dir, { recursive: true, force: true });
		}
	});
});

describe("FPGA agent tools", () => {
	it("includes all 6 calculator and golden_compare tools by default", async () => {
		const loaded = await loadAgent(path.resolve("agents/fpga"));
		const names = loaded.specs.map((s) => s.name);
		for (const expected of ["calc_fixed", "calc_cordic", "calc_crc", "calc_numbers", "calc_float", "calc_sizing", "golden_compare"]) {
			expect(names).toContain(expected);
		}
	});

	it("calc_float encodes and decodes float32/float16/bfloat16", async () => {
		const tool = CALC_TOOLS.find((t) => t.name === "calc_float")!;
		const enc = await tool.run({ format: "float32", value: 1 }, {} as never);
		expect(enc.ok).toBe(true);
		expect(enc.text).toContain("0x3F800000");
		const dec = await tool.run({ format: "float16", bits: "3C00" }, {} as never);
		expect(dec.text).toContain("Value: 1");
		const bad = await tool.run({ format: "float64", value: 1 }, {} as never);
		expect(bad.ok).toBe(false);
	});
});
