import { describe, expect, it } from "vitest";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	checkBdConnectivity,
	checkBdDiff,
	checkBlockDesignTcl,
	diffBlockDesigns,
	formatBlockDesignDiff,
} from "../src/fpga/bd-connectivity.ts";

const FIXTURES_DIR = join(import.meta.dirname, "fixtures", "bd-connectivity");

async function loadFixture(name: string): Promise<string> {
	return readFile(join(FIXTURES_DIR, name), "utf8");
}

describe("bd-connectivity", () => {
	it("accepts good.tcl with zero errors and populates cells and nets", async () => {
		const tcl = await loadFixture("good.tcl");
		const result = checkBlockDesignTcl(tcl);

		expect(result.findings.filter((f) => f.severity === "error")).toEqual([]);
		expect(result.findings).toEqual([]);
		expect(Object.keys(result.cells)).toEqual(
			expect.arrayContaining(["ps", "clk_wiz_0", "rst_0", "smartconnect_0", "axi_gpio_0", "axi_bram_ctrl_0"]),
		);
		expect(result.nets.clk_100).toBeDefined();
		expect(result.nets.clk_100!.endpoints.length).toBeGreaterThanOrEqual(6);
		expect(result.nets.rst_100_n).toBeDefined();
	});

	it("reports only address findings for broken-address.tcl", async () => {
		const tcl = await loadFixture("broken-address.tcl");
		const result = checkBlockDesignTcl(tcl);

		const errors = result.findings.filter((f) => f.severity === "error");
		expect(errors.length).toBeGreaterThanOrEqual(2);
		expect(new Set(result.findings.map((f) => f.kind))).toEqual(new Set(["address"]));
		expect(errors.some((f) => f.message.toLowerCase().includes("overlap"))).toBe(true);
		expect(errors.some((f) => f.cell === "axi_dma_0" && f.pin === "S_AXI_LITE")).toBe(true);
	});

	it("reports only clock findings for broken-clock.tcl", async () => {
		const tcl = await loadFixture("broken-clock.tcl");
		const result = checkBlockDesignTcl(tcl);

		const errors = result.findings.filter((f) => f.severity === "error");
		expect(errors.length).toBeGreaterThanOrEqual(3);
		expect(new Set(result.findings.map((f) => f.kind))).toEqual(new Set(["clock"]));
		expect(errors.some((f) => f.cell === "axi_gpio_0")).toBe(true);
		expect(errors.some((f) => f.message.toLowerCase().includes("different") || f.message.toLowerCase().includes("domain"))).toBe(true);
		expect(errors.some((f) => f.message.includes("FREQ_HZ"))).toBe(true);
	});

	it("reports only reset findings for broken-reset.tcl", async () => {
		const tcl = await loadFixture("broken-reset.tcl");
		const result = checkBlockDesignTcl(tcl);

		const errors = result.findings.filter((f) => f.severity === "error");
		expect(errors.length).toBeGreaterThanOrEqual(2);
		expect(new Set(result.findings.map((f) => f.kind))).toEqual(new Set(["reset"]));
		expect(errors.some((f) => f.cell === "axi_gpio_0" && f.pin === "s_axi_aresetn")).toBe(true);
		expect(errors.some((f) => f.cell === "axi_bram_ctrl_0")).toBe(true);
	});

	it("reports only interface findings for broken-interface.tcl", async () => {
		const tcl = await loadFixture("broken-interface.tcl");
		const result = checkBlockDesignTcl(tcl);

		const errors = result.findings.filter((f) => f.severity === "error");
		expect(errors.length).toBeGreaterThanOrEqual(2);
		expect(new Set(result.findings.map((f) => f.kind))).toEqual(new Set(["interface"]));
		expect(errors.some((f) => f.cell === "smartconnect_0" && f.pin === "M02_AXI")).toBe(true);
		expect(errors.some((f) => f.message.includes("DATA_WIDTH"))).toBe(true);
	});

	it("allows axi_clock_converter to bridge two different clock nets cleanly", () => {
		const tcl = `
create_bd_cell -type ip -vlnv generic:ip:processing_system:1.0 ps
create_bd_cell -type ip -vlnv generic:ip:clk_wiz:1.0 clk_wiz_0
create_bd_cell -type ip -vlnv generic:ip:proc_sys_reset:1.0 rst_100
create_bd_cell -type ip -vlnv generic:ip:proc_sys_reset:1.0 rst_200
create_bd_cell -type ip -vlnv generic:ip:axi_clock_converter:2.1 conv_0
create_bd_cell -type ip -vlnv generic:ip:axi_gpio:2.0 axi_gpio_0

connect_bd_net -net clk_100 [get_bd_pins clk_wiz_0/clk_out1 ps/M_AXI_GP0_ACLK rst_100/slowest_sync_clk conv_0/s_axi_aclk]
connect_bd_net -net clk_200 [get_bd_pins clk_wiz_0/clk_out2 rst_200/slowest_sync_clk conv_0/m_axi_aclk axi_gpio_0/s_axi_aclk]
connect_bd_net -net rst_100_n [get_bd_pins rst_100/peripheral_aresetn conv_0/s_axi_aresetn]
connect_bd_net -net rst_200_n [get_bd_pins rst_200/peripheral_aresetn conv_0/m_axi_aresetn axi_gpio_0/s_axi_aresetn]

connect_bd_intf_net [get_bd_intf_pins ps/M_AXI_GP0] [get_bd_intf_pins conv_0/S_AXI]
connect_bd_intf_net [get_bd_intf_pins conv_0/M_AXI] [get_bd_intf_pins axi_gpio_0/S_AXI]

assign_bd_address -offset 0x40000000 -range 64K -target_address_space [get_bd_addr_spaces ps/Data] [get_bd_addr_segs axi_gpio_0/S_AXI/Reg]
`;
		const result = checkBlockDesignTcl(tcl);
		expect(result.findings).toEqual([]);
	});

	it("handles separate address spaces with identical offsets and catches active-high POLARITY ports", () => {
		const tcl = `
create_bd_port -dir I -type clk ext_clk
create_bd_port -dir I -type rst ext_rst
set_property CONFIG.POLARITY {ACTIVE_HIGH} [get_bd_ports ext_rst]

create_bd_cell -type ip -vlnv generic:ip:processing_system:1.0 ps
create_bd_cell -type ip -vlnv generic:ip:axi_gpio:2.0 gpio_a
create_bd_cell -type ip -vlnv generic:ip:axi_gpio:2.0 gpio_b

connect_bd_net -net clk_net [get_bd_ports ext_clk] [get_bd_pins ps/M_AXI_GP0_ACLK]
connect_bd_net -net clk_net [get_bd_pins ps/M_AXI_GP1_ACLK] [get_bd_pins gpio_a/s_axi_aclk] [get_bd_pins gpio_b/s_axi_aclk]
connect_bd_net -net rst_bad [get_bd_ports ext_rst] [get_bd_pins gpio_a/s_axi_aresetn] [get_bd_pins gpio_b/s_axi_aresetn]

connect_bd_intf_net [get_bd_intf_pins ps/M_AXI_GP0] [get_bd_intf_pins gpio_a/S_AXI]
connect_bd_intf_net [get_bd_intf_pins ps/M_AXI_GP1] [get_bd_intf_pins gpio_b/S_AXI]

assign_bd_address -offset 0x40000000 -range 64K -target_address_space [get_bd_addr_spaces ps/M_AXI_GP0] [get_bd_addr_segs gpio_a/S_AXI/Reg]
assign_bd_address -offset 0x40000000 -range 64K -target_address_space [get_bd_addr_spaces ps/M_AXI_GP1] [get_bd_addr_segs gpio_b/S_AXI/Reg]
`;
		const result = checkBlockDesignTcl(tcl);
		expect(result.findings.some((f) => f.kind === "address")).toBe(false);
		expect(result.findings.filter((f) => f.kind === "reset")).toHaveLength(2);
		expect(result.findings.every((f) => f.kind === "reset")).toBe(true);
	});

	it("accepts good-hier.tcl with zero findings and resolves full hierarchical paths", async () => {
		const tcl = await loadFixture("good-hier.tcl");
		const result = checkBlockDesignTcl(tcl);

		expect(result.findings).toEqual([]);
		expect(Object.keys(result.cells)).toEqual(
			expect.arrayContaining([
				"ps",
				"clk_wiz_0",
				"rst_0",
				"subsys",
				"subsys/ic_0",
				"subsys/ch_a",
				"subsys/ch_a/gpio_0",
				"subsys/ch_b",
				"subsys/ch_b/gpio_0",
				"subsys/hls_0",
			]),
		);
		expect(result.cells["subsys/ch_a/gpio_0"]!.config["CONFIG.C_GPIO_WIDTH"]).toBe("8");
		expect(result.addresses.map((a) => a.cell)).toEqual([
			"subsys/ch_a/gpio_0",
			"subsys/ch_b/gpio_0",
			"subsys/hls_0",
		]);
	});

	it("detects cross-domain clock error across a hierarchy boundary in broken-hier-clock.tcl", async () => {
		const tcl = await loadFixture("broken-hier-clock.tcl");
		const result = checkBlockDesignTcl(tcl);

		expect(result.findings).toHaveLength(1);
		expect(result.findings[0]!.kind).toBe("clock");
		expect(result.findings[0]!.severity).toBe("error");
		expect(["periph/gpio_0", "smartconnect_0"]).toContain(result.findings[0]!.cell);
		expect(result.findings[0]!.message).toContain("periph/gpio_0/S_AXI");
		expect(result.findings[0]!.message).toContain("smartconnect_0/M00_AXI");
	});

	it("suppresses missing-address findings when bare assign_bd_address is present", () => {
		const tcl = `
create_bd_cell -type ip -vlnv generic:ip:processing_system:1.0 ps
create_bd_cell -type ip -vlnv generic:ip:axi_gpio:2.0 axi_gpio_0

connect_bd_net -net clk_100 [get_bd_pins ps/M_AXI_GP0_ACLK] [get_bd_pins axi_gpio_0/s_axi_aclk]
connect_bd_net -net rst_100_n [get_bd_pins ps/FCLK_RESET0_N] [get_bd_pins axi_gpio_0/s_axi_aresetn]
connect_bd_intf_net [get_bd_intf_pins ps/M_AXI_GP0] [get_bd_intf_pins axi_gpio_0/S_AXI]

assign_bd_address
`;
		const result = checkBlockDesignTcl(tcl);
		expect(result.findings).toEqual([]);
	});

	it("does not report false-positive unconnected clock/reset findings on unknown custom IP pins unless dangling", () => {
		const tcl = `
create_bd_cell -type ip -vlnv generic:ip:processing_system:1.0 ps
create_bd_cell -type ip -vlnv generic:ip:custom_ip:1.0 custom_0

connect_bd_net -net clk_100 [get_bd_pins ps/M_AXI_GP0_ACLK] [get_bd_pins custom_0/tile_clk]
connect_bd_net -net rst_100_n [get_bd_pins ps/FCLK_RESET0_N] [get_bd_pins custom_0/tile_rstn]
connect_bd_intf_net [get_bd_intf_pins ps/M_AXI_GP0] [get_bd_intf_pins custom_0/S_AXI]

assign_bd_address -offset 0x40000000 -range 64K -target_address_space [get_bd_addr_spaces ps/Data] [get_bd_addr_segs custom_0/S_AXI/Reg]
`;
		const result = checkBlockDesignTcl(tcl);
		expect(result.findings).toEqual([]);
	});

	it("diffs added/removed cells, hierarchical net/intf connections, and changed CONFIG properties", async () => {
		const [baseTcl, candTcl] = await Promise.all([
			loadFixture("diff-base.tcl"),
			loadFixture("diff-cand.tcl"),
		]);

		const same = diffBlockDesigns(baseTcl, baseTcl);
		expect(same.hasChanges).toBe(false);
		expect(same.addedCells).toEqual([]);
		expect(same.removedCells).toEqual([]);
		expect(same.addedNetConnections).toEqual([]);
		expect(same.removedNetConnections).toEqual([]);
		expect(same.addedIntfConnections).toEqual([]);
		expect(same.removedIntfConnections).toEqual([]);
		expect(same.changedConfig).toEqual({});

		const diff = diffBlockDesigns(baseTcl, candTcl);
		expect(diff.hasChanges).toBe(true);
		expect(diff.addedCells).toEqual(["subsys", "subsys/axi_bram_ctrl_0"]);
		expect(diff.removedCells).toEqual(["old_timer_0"]);
		expect(diff.changedConfig).toEqual({
			axi_gpio_0: {
				"CONFIG.C_ALL_OUTPUTS": { before: undefined, after: "1" },
				"CONFIG.C_GPIO_WIDTH": { before: "4", after: "8" },
			},
			smartconnect_0: {
				"CONFIG.NUM_MI": { before: "2", after: "3" },
			},
		});

		expect(diff.addedIntfConnections).toEqual([
			["smartconnect_0/M01_AXI", "subsys/S_AXI"],
			["smartconnect_0/M01_AXI", "subsys/axi_bram_ctrl_0/S_AXI"],
			["subsys/S_AXI", "subsys/axi_bram_ctrl_0/S_AXI"],
		]);
		expect(diff.removedIntfConnections).toEqual([
			["old_timer_0/S_AXI", "smartconnect_0/M01_AXI"],
		]);

		expect(diff.addedNetConnections).toContainEqual([
			"subsys/axi_bram_ctrl_0/s_axi_aclk",
			"subsys/s_axi_aclk",
		]);
		expect(diff.addedNetConnections).toContainEqual([
			"clk_wiz_0/clk_out1",
			"subsys/s_axi_aclk",
		]);
		expect(diff.removedNetConnections).toContainEqual([
			"clk_wiz_0/clk_out1",
			"old_timer_0/s_axi_aclk",
		]);

		const formatted = formatBlockDesignDiff(diff);
		expect(formatted).toContain("Added cells:");
		expect(formatted).toContain("subsys/axi_bram_ctrl_0");
		expect(formatted).toContain("Removed cells:");
		expect(formatted).toContain("old_timer_0");
		expect(formatted).toContain("CONFIG.NUM_MI: 2 -> 3");
	});

	it("ignores net renames and auto-net renumbering when endpoints match", () => {
		const a = `
create_bd_cell -type ip -vlnv generic:ip:axi_gpio:2.0 g0
create_bd_cell -type ip -vlnv generic:ip:axi_gpio:2.0 g1
connect_bd_net -net clk_a [get_bd_pins g0/s_axi_aclk] [get_bd_pins g1/s_axi_aclk]
connect_bd_intf_net [get_bd_intf_pins g0/S_AXI] [get_bd_intf_pins g1/S_AXI]
`;
		const b = `
create_bd_cell -type ip -vlnv generic:ip:axi_gpio:2.0 g1
create_bd_cell -type ip -vlnv generic:ip:axi_gpio:2.0 g0
connect_bd_net -net clk_b [get_bd_pins g1/s_axi_aclk] [get_bd_pins g0/s_axi_aclk]
connect_bd_intf_net -intf_net link_1 [get_bd_intf_pins g1/S_AXI] [get_bd_intf_pins g0/S_AXI]
`;
		const diff = diffBlockDesigns(a, b);
		expect(diff.hasChanges).toBe(false);
	});

	it("checks and diffs BD Tcl files in a workspace", async () => {
		const [goodTcl, brokenResetTcl, baseTcl, candTcl] = await Promise.all([
			loadFixture("good.tcl"),
			loadFixture("broken-reset.tcl"),
			loadFixture("diff-base.tcl"),
			loadFixture("diff-cand.tcl"),
		]);
		const ws = await mkdtemp(join(tmpdir(), "fpga-bd-conn-"));
		try {
			await mkdir(join(ws, "bd"), { recursive: true });
			await writeFile(join(ws, "bd", "design_1.tcl"), goodTcl, "utf8");
			const okConn = await checkBdConnectivity(ws);
			expect(okConn.ok).toBe(true);

			await writeFile(join(ws, "bd", "design_1.tcl"), brokenResetTcl, "utf8");
			const failConn = await checkBdConnectivity(ws);
			expect(failConn.ok).toBe(false);
			expect(failConn.text).toContain("reset");

			await writeFile(join(ws, "bd", "accepted_bd.tcl"), baseTcl, "utf8");
			await writeFile(join(ws, "bd", "design_1.tcl"), baseTcl, "utf8");
			const okDiff = await checkBdDiff(ws);
			expect(okDiff.ok).toBe(true);

			await writeFile(join(ws, "bd", "design_1.tcl"), candTcl, "utf8");
			const failDiff = await checkBdDiff(ws);
			expect(failDiff.ok).toBe(false);
			expect(failDiff.text).toContain("subsys/axi_bram_ctrl_0");
			expect(failDiff.text).toContain("old_timer_0");
		} finally {
			await rm(ws, { recursive: true, force: true });
		}
	});
});
