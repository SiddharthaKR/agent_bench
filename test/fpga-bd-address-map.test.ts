import { describe, expect, it } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	checkBdAddressMap,
	diffAddressMaps,
	formatAddressMapDiff,
	parseAddressMap,
} from "../src/fpga/bd-address-map.ts";

describe("bd-address-map (F2)", () => {
	const acceptedJson = JSON.stringify({
		segments: [
			{ space: "/zynq_ultra_ps_e_0/Data", segment: "/axi_gpio_0/S_AXI/Reg", base: "0xA0000000", range: "0x10000" },
			{ space: "/zynq_ultra_ps_e_0/Data", segment: "/axi_dma_0/S_AXI_LITE/Reg", base: "0xA0010000", range: "0x10000" },
			{ space: "/zynq_ultra_ps_e_0/Data", segment: "/old_ip_0/S_AXI/Reg", base: "0xA0020000", range: "0x1000" },
		],
	});

	it("parses JSON address maps in stable sorted order", () => {
		const parsed = parseAddressMap(acceptedJson);
		expect(parsed.map((s) => s.segment)).toEqual([
			"/axi_dma_0/S_AXI_LITE/Reg",
			"/axi_gpio_0/S_AXI/Reg",
			"/old_ip_0/S_AXI/Reg",
		]);
		expect(parsed[0]!.base).toBe("0xa0010000");
	});

	it("diffs added, moved, and removed segments with old and new addresses", () => {
		const accepted = parseAddressMap(acceptedJson);
		const current = parseAddressMap(JSON.stringify({
			segments: [
				{ space: "/zynq_ultra_ps_e_0/Data", segment: "/axi_gpio_0/S_AXI/Reg", base: "0xA0000000", range: "0x10000" },
				{ space: "/zynq_ultra_ps_e_0/Data", segment: "/axi_dma_0/S_AXI_LITE/Reg", base: "0xA0040000", range: "0x10000" },
				{ space: "/zynq_ultra_ps_e_0/Data", segment: "/new_fft_0/S_AXI/Reg", base: "0xA0050000", range: "0x2000" },
			],
		}));

		const diff = diffAddressMaps(accepted, current);
		expect(diff.hasChanges).toBe(true);
		expect(diff.added).toHaveLength(1);
		expect(diff.added[0]!.segment).toBe("/new_fft_0/S_AXI/Reg");
		expect(diff.moved).toHaveLength(1);
		expect(diff.moved[0]!.oldBase).toBe("0xa0010000");
		expect(diff.moved[0]!.newBase).toBe("0xa0040000");
		expect(diff.removed).toHaveLength(1);
		expect(diff.removed[0]!.segment).toBe("/old_ip_0/S_AXI/Reg");

		const text = formatAddressMapDiff(diff);
		expect(text).toContain("Added:");
		expect(text).toContain("/new_fft_0/S_AXI/Reg");
		expect(text).toContain("Moved:");
		expect(text).toContain("0xa0010000 -> 0xa0040000");
		expect(text).toContain("Removed:");
		expect(text).toContain("/old_ip_0/S_AXI/Reg");
	});

	it("checks workspace address map against accepted map before build", async () => {
		const ws = await mkdtemp(join(tmpdir(), "fpga-bd-addr-"));
		try {
			await mkdir(join(ws, "bd"), { recursive: true });
			await mkdir(join(ws, "reports"), { recursive: true });
			await writeFile(join(ws, "bd", "accepted_address_map.json"), acceptedJson, "utf8");
			await writeFile(join(ws, "reports", "bd_address_map.json"), acceptedJson, "utf8");
			const okRes = await checkBdAddressMap(ws);
			expect(okRes.ok).toBe(true);
			expect(okRes.text).toContain("matches accepted");

			await writeFile(join(ws, "reports", "bd_address_map.json"), JSON.stringify({
				segments: [
					{ space: "/zynq_ultra_ps_e_0/Data", segment: "/axi_gpio_0/S_AXI/Reg", base: "0xA0000000", range: "0x10000" },
					{ space: "/zynq_ultra_ps_e_0/Data", segment: "/axi_dma_0/S_AXI_LITE/Reg", base: "0xA0090000", range: "0x10000" },
					{ space: "/zynq_ultra_ps_e_0/Data", segment: "/old_ip_0/S_AXI/Reg", base: "0xA0020000", range: "0x1000" },
				],
			}), "utf8");
			const failRes = await checkBdAddressMap(ws);
			expect(failRes.ok).toBe(false);
			expect(failRes.text).toContain("Moved:");
			expect(failRes.text).toContain("0xa0010000 -> 0xa0090000");
		} finally {
			await rm(ws, { recursive: true, force: true });
		}
	});
});
