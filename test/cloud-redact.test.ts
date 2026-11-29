import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { collectRedactionTerms, redactMessage, unredactMessage } from "../src/cloud/redact.ts";
import { normalizeRedactionConfig } from "../src/shared/cloud.ts";

const tempDirs: string[] = [];

async function makeWorkspace(): Promise<string> {
	const dir = await mkdtemp(path.join(os.tmpdir(), "ab-redact-test-"));
	tempDirs.push(dir);
	return dir;
}

afterEach(async () => {
	while (tempDirs.length) {
		await rm(tempDirs.pop()!, { recursive: true, force: true });
	}
});

describe("cloud redaction", () => {
	const emptyTerms = { modules: [], signals: [], hosts: [], folders: [] };

	test("a kept file path stays intact even when its filename and folders match other kinds", () => {
		const terms = { ...emptyTerms, folders: ["rtl"], files: ["core.sv"] };
		const input = "rtl/core.sv and core.sv";
		const result = redactMessage(input, terms, { keep: ["rtl/core.sv"] });
		expect(result.redacted).toBe("rtl/core.sv and PATH_1");
		const nested = redactMessage(input, terms, { keep: ["rtl"] });
		expect(nested.redacted).toBe("rtl/PATH_1 and PATH_1");
		expect(unredactMessage(nested.redacted, nested.mapping)).toBe(input);
	});

	test("recognizes declarations at the end of large RTL files", async () => {
		const ws = await makeWorkspace();
		await writeFile(path.join(ws, "large.sv"), "//" + "x".repeat(512 * 1024) + "\nmodule private_block; endmodule");
		const result = redactMessage("private_block", await collectRedactionTerms(ws));
		expect(result.redacted).toBe("MOD_1");
	});

	test("an overlapping configured folder does not expose part of a confidential phrase", () => {
		const terms = { ...emptyTerms, folders: ["Design Group"] };
		const input = "Design Group Holdings";
		const result = redactMessage(input, terms, { words: ["Group Holdings"] });
		expect(result.redacted).toMatch(/^(?:PATH|WORD)_\d+$/);
		expect(unredactMessage(result.redacted, result.mapping)).toBe(input);
	});

	test("adding and deleting custom words takes effect on the next message", () => {
		expect(redactMessage("North South", emptyTerms, { words: ["North"] }).redacted).toBe("WORD_1 South");
		expect(redactMessage("North South", emptyTerms, { words: ["South"] }).redacted).toBe("North WORD_1");
	});

	test("preserves literal placeholders and original case when restoring a reply", () => {
		const input = "WORD_1 Axle AXLE Axle";
		const result = redactMessage(input, emptyTerms, { words: ["Axle"] });
		expect(result.redacted).toBe("WORD_1 WORD_2 WORD_3 WORD_2");
		expect(unredactMessage(result.redacted, result.mapping)).toBe(input);
	});

	test("recognizes DNS names and IPv6 literals without configured hosts", () => {
		const input = "Visit compiler.team.internal, [2001:db8::ab] and ::1.";
		const result = redactMessage(input, emptyTerms);
		expect(result.redacted).toBe("Visit HOST_1, [HOST_2] and HOST_3.");
		expect(unredactMessage(result.redacted, result.mapping)).toBe(input);
	});

	test("redacts quoted paths containing spaces, single-component absolute paths and UNC shares", () => {
		const input = 'Read "C:\\Secret Project\\design.sv", /private and \\\\server\\private\\design.sv.';
		const result = redactMessage(input, emptyTerms);
		expect(result.redacted).toBe('Read "PATH_1", PATH_2 and PATH_3.');
		expect(unredactMessage(result.redacted, result.mapping)).toBe(input);
	});

	test("recognizes project filenames, one-letter Verilog nets and case-insensitive VHDL ports after vector ports", async () => {
		const ws = await makeWorkspace();
		await writeFile(path.join(ws, "special.vhd"), "entity Mixer is port (data : in bit_vector(7 downto 0); GateEnable : out bit); end;");
		await writeFile(path.join(ws, "glue.v"), "module glue(input wire d); wire q; endmodule");
		const terms = await collectRedactionTerms(ws);
		const input = "MIXER gateenable d q special.vhd";
		const result = redactMessage(input, terms);
		expect(result.redacted).toBe("MOD_1 SIG_1 SIG_2 SIG_3 PATH_1");
		expect(unredactMessage(result.redacted, result.mapping)).toBe(input);
	});

	test("redacts RTL modules, signals, addresses, hosts, paths, FPGA parts, and custom words, then maps back", async () => {
		const ws = await makeWorkspace();
		await mkdir(path.join(ws, "rtl", "secret_core"), { recursive: true });
		await writeFile(
			path.join(ws, "rtl", "secret_core", "fir_filter_top.sv"),
			[
				"module fir_filter_top (",
				"  input logic clk,",
				"  input logic [15:0] sample_in_bus,",
				"  output logic [31:0] acc_out_reg",
				");",
				"  logic [31:0] internal_tap_sum;",
				"endmodule",
			].join("\n"),
			"utf8",
		);
		await writeFile(
			path.join(ws, "rtl", "legacy.vhd"),
			[
				"entity dma_bridge is",
				"  port (axi_rdata_bus : in std_logic_vector(31 downto 0));",
				"end entity;",
			].join("\n"),
			"utf8",
		);

		const config = normalizeRedactionConfig({
			words: ["AcmeCorp", "ProjectFalcon"],
			keep: ["clk"],
		});

		const terms = await collectRedactionTerms(ws, {
			"mac-studio": { ssh: "siddh@172.20.1.187" },
		});

		const input = [
			"In ProjectFalcon for AcmeCorp, module fir_filter_top and dma_bridge fail timing.",
			"Signal sample_in_bus drives internal_tap_sum and acc_out_reg on clk, plus axi_rdata_bus.",
			"Base address is 0x4000_1000 and CSR 0xDEAD0004 on 172.20.1.187 (mac-studio).",
			"File rtl/secret_core/fir_filter_top.sv targets xczu28dr-ffvg1517-2-e.",
			"Second mention: fir_filter_top and sample_in_bus and 0x4000_1000.",
		].join("\n");

		const { redacted, mapping } = redactMessage(input, terms, config);

		expect(redacted).not.toContain("ProjectFalcon");
		expect(redacted).not.toContain("AcmeCorp");
		expect(redacted).not.toContain("fir_filter_top");
		expect(redacted).not.toContain("dma_bridge");
		expect(redacted).not.toContain("sample_in_bus");
		expect(redacted).not.toContain("internal_tap_sum");
		expect(redacted).not.toContain("acc_out_reg");
		expect(redacted).not.toContain("axi_rdata_bus");
		expect(redacted).not.toContain("0x4000_1000");
		expect(redacted).not.toContain("0xDEAD0004");
		expect(redacted).not.toContain("172.20.1.187");
		expect(redacted).not.toContain("mac-studio");
		expect(redacted).not.toContain("rtl/secret_core/fir_filter_top.sv");
		expect(redacted).not.toContain("xczu28dr-ffvg1517-2-e");

		// Keep list preserves clk
		expect(redacted).toContain("clk");

		// Stable placeholders
		expect(redacted).toMatch(/MOD_1/);
		expect(redacted).toMatch(/SIG_1/);
		expect(redacted).toMatch(/ADDR_1/);
		expect(redacted).toMatch(/HOST_1/);
		expect(redacted).toMatch(/PATH_1/);
		expect(redacted).toMatch(/PART_1/);
		expect(redacted).toMatch(/WORD_1/);

		// Second mention reuses the exact same placeholders
		const firstMod = redacted.match(/MOD_\d+/)![0];
		expect(redacted.split(firstMod).length - 1).toBe(2);

		// Round-trip mapping back
		const reply = `Check ${firstMod} at ${Object.keys(mapping).find((k) => k.startsWith("ADDR_"))!} and ${Object.keys(mapping).find((k) => k.startsWith("PART_"))!}.`;
		const restored = unredactMessage(reply, mapping);
		expect(restored).toContain("fir_filter_top");
		expect(restored).toContain("0x4000_1000");
		expect(restored).toContain("xczu28dr-ffvg1517-2-e");
	});

	test("respects kinds switched off", async () => {
		const ws = await makeWorkspace();
		await writeFile(path.join(ws, "top.v"), "module secret_mod(input wire secret_sig); endmodule\n", "utf8");
		const terms = await collectRedactionTerms(ws);
		const config = normalizeRedactionConfig({
			kinds: { modules: false, signals: false, addresses: false, hosts: false, paths: false, parts: false, words: false },
			words: ["SecretWord"],
		});
		const input = "secret_mod secret_sig 0x1234 10.0.0.1 rtl/top.v xc7a100tcsg324-1 SecretWord";
		const { redacted, mapping } = redactMessage(input, terms, config);
		expect(redacted).toBe(input);
		expect(Object.keys(mapping)).toHaveLength(0);
	});

	test("handles keep list for addresses, words, and signals, and avoids partial placeholder collisions on unredact", () => {
		const config = normalizeRedactionConfig({
			words: ["alpha", "beta", "gamma", "delta", "epsilon", "zeta", "eta", "theta", "iota", "kappa"],
			keep: ["beta", "0x0000"],
		});
		const input = "alpha beta gamma delta epsilon zeta eta theta iota kappa 0x0000 0x1000";
		const { redacted, mapping } = redactMessage(input, { modules: [], signals: [], hosts: [], folders: [] }, config);
		expect(redacted).toContain("beta");
		expect(redacted).toContain("0x0000");
		expect(redacted).not.toContain("alpha");
		expect(redacted).not.toContain("0x1000");
		expect(unredactMessage(redacted, mapping)).toBe(input);
	});
});
