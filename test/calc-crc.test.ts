import { execFile } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { computeCrc, CRC_PRESETS, generateCrcVerilog, generateCrcVhdl, parseInputBytes } from "../src/calc/crc.ts";

const execFileAsync = promisify(execFile);

describe("CRC presets on 123456789", () => {
	const checks: Array<[keyof typeof CRC_PRESETS, bigint]> = [
		["CRC-8", 0xf4n],
		["CRC-16/CCITT-FALSE", 0x29b1n],
		["CRC-16/MODBUS", 0x4b37n],
		["CRC-32", 0xcbf43926n],
		["CRC-32C", 0xe3069283n],
	];

	for (const [name, expected] of checks) {
		it(`matches ${name} check value`, () => {
			const res = computeCrc(parseInputBytes("123456789", "text"), CRC_PRESETS[name]!);
			expect(res.value).toBe(expected);
		});
	}

	it("parses hex input bytes", () => {
		const bytes = parseInputBytes("31 32 33 34 35 36 37 38 39", "hex");
		const res = computeCrc(bytes, CRC_PRESETS["CRC-32"]!);
		expect(res.value).toBe(0xcbf43926n);
	});
});

describe("CRC HDL generator", () => {
	it("generates valid VHDL syntax", () => {
		const vhdl = generateCrcVhdl(CRC_PRESETS["CRC-8"]!, 8, "crc8_par");
		expect(vhdl).toContain("entity crc8_par is");
		expect(vhdl).toContain("crc_out(");
	});

	it("simulates generated Verilog with Icarus on 123456789 and matches CRC-32", async () => {
		try {
			await execFileAsync("iverilog", ["-V"]);
		} catch {
			// Skip cleanly if iverilog is not on PATH.
			return;
		}
		const cfg = CRC_PRESETS["CRC-32"]!;
		const verilog = generateCrcVerilog(cfg, 8, "crc32_par");
		const tb = `\`timescale 1ns/1ps
module tb;
  reg [31:0] crc_in;
  reg [7:0] data_in;
  wire [31:0] crc_out;
  crc32_par dut(.crc_in(crc_in), .data_in(data_in), .crc_out(crc_out));
  reg [7:0] msg [0:8];
  integer i;
  initial begin
    msg[0]=8'h31; msg[1]=8'h32; msg[2]=8'h33;
    msg[3]=8'h34; msg[4]=8'h35; msg[5]=8'h36;
    msg[6]=8'h37; msg[7]=8'h38; msg[8]=8'h39;
    crc_in = 32'hFFFFFFFF;
    for (i = 0; i < 9; i = i + 1) begin
      data_in = msg[i];
      #1;
      crc_in = crc_out;
    end
    $display("CRC=%08x", crc_in ^ 32'hFFFFFFFF);
    $finish;
  end
endmodule
`;
		const dir = await fs.mkdtemp(path.join(os.tmpdir(), "crc-icarus-"));
		try {
			const dutPath = path.join(dir, "crc32_par.v");
			const tbPath = path.join(dir, "tb.v");
			const outPath = path.join(dir, "sim.vvp");
			await fs.writeFile(dutPath, verilog, "utf8");
			await fs.writeFile(tbPath, tb, "utf8");
			await execFileAsync("iverilog", ["-o", outPath, dutPath, tbPath]);
			const { stdout } = await execFileAsync("vvp", [outPath]);
			expect(stdout.toLowerCase()).toContain("crc=cbf43926");
		} finally {
			await fs.rm(dir, { recursive: true, force: true });
		}
	});
});
