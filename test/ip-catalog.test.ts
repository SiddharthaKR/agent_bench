import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it, vi } from "vitest";
import { findVivadoRoot, ipSearch, ipPins, ipParams, ipReference } from "../src/tools/ip/catalog.ts";

const fixture = fileURLToPath(new URL("./fixtures/vivado/", import.meta.url));
const direct = path.join(fixture, "Vivado");
const temps: string[] = [];
function temp() {
	const dir = mkdtempSync(path.join(os.tmpdir(), "vivado-test-"));
	temps.push(dir);
	return dir;
}
afterEach(() => {
	vi.unstubAllEnvs();
	for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

it("finds both install layouts and the environment or PATH executable without starting it", () => {
	expect(findVivadoRoot(fixture)).toBe(direct);
	expect(findVivadoRoot(direct)).toBe(direct);
	vi.stubEnv("XILINX_VIVADO", fixture);
	expect(findVivadoRoot()).toBe(direct);
	const install = temp();
	mkdirSync(path.join(install, "bin"));
	mkdirSync(path.join(install, "data/ip/xilinx"), { recursive: true });
	writeFileSync(path.join(install, "bin", process.platform === "win32" ? "vivado.bat" : "vivado"), "", { mode: 0o755 });
	vi.stubEnv("XILINX_VIVADO", "");
	vi.stubEnv("PATH", path.join(install, "bin"));
	expect(findVivadoRoot()).toBe(install);
});
it("reports an absent configured install in one actionable line", () => {
	const missing = temp();
	for (const result of [ipSearch("DMA", missing), ipPins("axi_dma", undefined, missing), ipParams("axi_dma", "", 0, 20, missing)]) {
		expect(result.split("\n")).toHaveLength(1);
		expect(result).toContain("vivado.root");
	}
	expect(ipReference("axi_dma", "", missing)).toBe("");
});
it("searches names, descriptions and display-name words", () => {
	for (const q of ["axi_dma", "scatter gather", "direct access"]) {
		expect(ipSearch(q, fixture)).toBe("axi_dma  xilinx.com:ip:axi_dma:7.1  AXI Direct Memory Access");
	}
});
it("reads mapped pins, inherited conditions, associated buses, standalone pins and generated interfaces", () => {
	const pins = ipPins("axi_dma", "7.1", fixture);
	expect(pins).toContain("CLK [clock slave] pin aclk for M_AXI only if (USE_CLK = 1)");
	expect(pins).toContain("irq out");
	expect(pins).not.toContain("m_axi_data");
	// Catalog declarations ("*_decl") are not pins of a block: they are left out, with where the real names come from.
	const generated = ipPins("blk_mem_gen", undefined, fixture);
	expect(generated).toContain("this IP makes its pins when it is configured, so the catalog cannot list them");
	expect(generated).toContain("bd_edit lists the block's real pins");
	expect(generated).not.toMatch(/_decl/);
	expect(ipPins("axi_dma", "9.0", fixture)).toMatch(/not found.*9\.0/i);
	// The VLNV ip_search prints works as the name; its version counts unless one is given.
	expect(ipPins("xilinx.com:ip:axi_dma:7.1", undefined, fixture)).toBe(pins);
	expect(ipPins("xilinx.com:ip:axi_dma:9.0", undefined, fixture)).toMatch(/not found.*9\.0/i);
	expect(ipPins("xilinx.com:ip:axi_dma", "7.1", fixture)).toBe(pins);
	expect(ipParams("xilinx.com:ip:axi_dma:7.1", "width", 0, 20, fixture)).toContain("DATA_WIDTH = 32");
	expect(ipPins("axi dma; rm", undefined, fixture)).toBe("Use a plain IP name such as axi_dma, or a full VLNV such as xilinx.com:ip:axi_dma:7.1.");
});
it("pages and filters component parameters without including bus parameters", () => {
	const page = ipParams("axi_dma", "", 0, 1, fixture);
	expect(page).toContain("USE_CLK = 1");
	expect(page).toContain("offset 1");
	expect(page).not.toContain("DATA_WIDTH");
	expect(ipParams("axi_dma", "width", 0, 20, fixture)).toContain("DATA_WIDTH = 32");
	expect(ipParams("axi_dma", "", 0, 20, fixture)).not.toContain("ASSOCIATED_BUSIF");
});
it("shows how to write a setting in a bd_edit list, in English and Japanese", () => {
	expect(ipParams("axi_dma", "", 0, 1, fixture)).toContain("In a bd_edit list, write a setting as: set <block> USE_CLK <value>");
	expect(ipParams("axi_dma", "", 0, 1, fixture, true)).toContain("bd_edit のリストでは設定を次のように書きます: set <ブロック> USE_CLK <値>");
});
it("shows a parameter's allowed range when the catalog gives one", () => {
	const root = temp();
	const base = path.join(root, "data/ip/xilinx/axi_dma_v7_1");
	cpSync(path.join(direct, "data/ip/xilinx/axi_dma_v7_1"), base, { recursive: true });
	const file = path.join(base, "component.xml");
	writeFileSync(file, readFileSync(file, "utf8").replace(/(<s:name>DATA_WIDTH<\/s:name>\s*<s:value)/, '$1 s:minimum="8" s:maximum="1024"'));
	expect(ipParams("axi_dma", "width", 0, 20, root)).toContain("DATA_WIDTH = 32 (8 to 1024)");
	expect(ipParams("axi_dma", "use_clk", 0, 20, root)).toMatch(/USE_CLK = 1$/m);
});
it("uses numeric versions and caps long pin listings with an omitted count", () => {
	const root = temp();
	const base = path.join(root, "data/ip/xilinx/axi_dma_v7_1");
	cpSync(path.join(direct, "data/ip/xilinx/axi_dma_v7_1"), base, { recursive: true });
	const newer = path.join(root, "data/ip/xilinx/axi_dma_v7_10");
	mkdirSync(newer);
	const xml = readFileSync(path.join(base, "component.xml"), "utf8")
		.replace("7.1", "7.10").replace("</s:ports>", Array.from({ length: 50 }, (_, i) => "<s:port><s:name>pin_" + i + "</s:name></s:port>").join("") + "</s:ports>");
	writeFileSync(path.join(newer, "component.xml"), xml);
	const pins = ipPins("axi_dma", undefined, root);
	expect(pins).toContain("axi_dma:7.10");
	expect(pins.split("\n").length).toBeLessThanOrEqual(41);
	expect(pins).toMatch(/\d+ more/);
	expect(ipPins("axi_dma", "7.1", root)).toContain("axi_dma:7.1 ");
});
it("matches task names and trims placed IP to the requested pins even when the task names the IP", () => {
	const bd = "create_bd_cell -type ip -vlnv xilinx.com:ip:axi_dma:7.1 dma";
	const ref = ipReference("Add AXI GPIO and connect AXI DMA aclk", bd, fixture);
	expect(ref).toContain("axi_gpio:2.0");
	expect(ref).toContain("CLK [clock slave]");
	expect(ref).not.toContain("irq out");
	expect(ipReference("Change the clock", bd, fixture)).toBe("");
});
