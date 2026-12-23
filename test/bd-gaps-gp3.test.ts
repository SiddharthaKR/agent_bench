// GP3a: the card and the result list each newly connected pin once, with its net and the pin that drives it.
// Synthetic write_bd_tcl text (a pattern generator, two queues, a monitor); write_bd_tcl lists a net's driver first.
import { describe, expect, it } from "vitest";
import { diffBlockDesigns, formatBlockDesignChanges, formatBlockDesignDiff } from "../src/fpga/bd-connectivity.ts";
import { namedPinNote } from "../src/tools/block_design.ts";

const BASE = String.raw`
create_bd_port -dir I -type clk ref_clk
create_bd_cell -type ip -vlnv v:ip:pattern_gen:1.0 gen_0
create_bd_cell -type ip -vlnv v:ip:queue:1.0 q_0
create_bd_cell -type ip -vlnv v:ip:queue:1.0 q_1
connect_bd_net -net ref_clk_1 [get_bd_ports ref_clk] [get_bd_pins gen_0/clk_in]
connect_bd_net -net gen_0_clk_out [get_bd_pins gen_0/clk_out] [get_bd_pins q_0/clk] [get_bd_pins q_1/clk]
connect_bd_net -net gen_0_rst_n [get_bd_pins gen_0/rst_n] [get_bd_pins q_0/resetn] [get_bd_pins q_1/resetn]
connect_bd_net -net old_link [get_bd_pins gen_0/flag] [get_bd_pins q_1/stall]
connect_bd_intf_net -intf_net q_0_out [get_bd_intf_pins q_0/M] [get_bd_intf_pins q_1/S]
`;
const CAND = String.raw`
create_bd_port -dir I -type clk ref_clk
create_bd_cell -type ip -vlnv v:ip:pattern_gen:1.0 gen_0
create_bd_cell -type ip -vlnv v:ip:queue:1.0 q_0
create_bd_cell -type ip -vlnv v:ip:queue:1.0 q_1
create_bd_cell -type ip -vlnv v:ip:monitor:1.0 mon
connect_bd_net -net ref_clk_1 [get_bd_ports ref_clk] [get_bd_pins gen_0/clk_in]
connect_bd_net -net gen_0_clk_out [get_bd_pins gen_0/clk_out] [get_bd_pins mon/clk] [get_bd_pins mon/probe0] [get_bd_pins q_0/clk] [get_bd_pins q_1/clk]
connect_bd_net -net gen_0_rst_n [get_bd_pins gen_0/rst_n] [get_bd_pins mon/probe1] [get_bd_pins q_0/resetn] [get_bd_pins q_1/resetn]
connect_bd_net -net gen_0_ready [get_bd_pins gen_0/ready] [get_bd_pins mon/probe2]
connect_bd_intf_net -intf_net q_0_out [get_bd_intf_pins q_0/M] [get_bd_intf_pins q_1/S]
connect_bd_intf_net -intf_net q_1_out [get_bd_intf_pins q_1/M] [get_bd_intf_pins mon/SLOT_0]
`;

describe("GP3a one line per new connection", () => {
	const diff = diffBlockDesigns(BASE, CAND);
	it("lists each new pin once with its net and driver; removed connections come first", () => {
		expect(formatBlockDesignChanges(diff, false)).toBe([
			"Block design changed compared to baseline:",
			"Removed connections:",
			"- gen_0/flag <-> q_1/stall",
			"Added cells:",
			"- mon",
			"New connections:",
			"- mon/clk <- net gen_0_clk_out (driven by gen_0/clk_out; also mon/probe0)",
			"- mon/probe1 <- net gen_0_rst_n (driven by gen_0/rst_n)",
			"- mon/probe2 <- net gen_0_ready (driven by gen_0/ready)",
			"- mon/SLOT_0 <- interface net q_1_out (q_1/M)",
		].join("\n"));
	});
	it("in Japanese, with names verbatim", () => {
		expect(formatBlockDesignChanges(diff, true)).toBe([
			"ブロックデザインの変更:",
			"削除された接続:",
			"- gen_0/flag <-> q_1/stall",
			"追加されたブロック:",
			"- mon",
			"新しい接続:",
			"- mon/clk <- ネット gen_0_clk_out (駆動元 gen_0/clk_out。同じネット: mon/probe0)",
			"- mon/probe1 <- ネット gen_0_rst_n (駆動元 gen_0/rst_n)",
			"- mon/probe2 <- ネット gen_0_ready (駆動元 gen_0/ready)",
			"- mon/SLOT_0 <- インターフェースネット q_1_out (q_1/M)",
		].join("\n"));
	});
	it("loses no added pair: every one is a new pin with a pin of its net, or listed as joined", () => {
		const lines = diff.newNetPins!;
		const covered = (a: string, b: string) => lines.some((l) => {
			const on = new Set([l.driver, ...l.pins, ...l.others]);
			return on.has(a) && on.has(b) && (l.pins.includes(a) || l.pins.includes(b));
		}) || diff.joinedNetConnections!.some(([x, y]) => x === a && y === b);
		for (const [a, b] of diff.addedNetConnections) expect(covered(a, b), `${a} <-> ${b}`).toBe(true);
	});
	it("a pin moved to another net is a new pin there; two whole nets joined are listed as pairs", () => {
		const moved = diffBlockDesigns(
			"connect_bd_net -net a [get_bd_pins x/o] [get_bd_pins y/i]\nconnect_bd_net -net b [get_bd_pins z/o] [get_bd_pins w/i]",
			"connect_bd_net -net a [get_bd_pins x/o] [get_bd_pins y/i] [get_bd_pins w/i]\nconnect_bd_net -net b [get_bd_pins z/o]",
		);
		expect(formatBlockDesignChanges(moved, false)).toContain("Removed connections:\n- w/i <-> z/o");
		expect(formatBlockDesignChanges(moved, false)).toContain("New connections:\n- w/i <- net a (driven by x/o)");
		const joined = diffBlockDesigns(
			"connect_bd_net -net a [get_bd_pins x/o] [get_bd_pins y/i]\nconnect_bd_net -net b [get_bd_pins z/o] [get_bd_pins w/i]",
			"connect_bd_net -net a [get_bd_pins x/o] [get_bd_pins y/i] [get_bd_pins z/o] [get_bd_pins w/i]",
		);
		expect(formatBlockDesignChanges(joined, false)).toBe("Block design changed compared to baseline:\nJoined nets:\n- w/i <-> x/o\n- w/i <-> y/i\n- x/o <-> z/o\n- y/i <-> z/o");
		expect(formatBlockDesignChanges(joined, true)).toContain("つながったネット:\n- w/i <-> x/o");
	});
	it("the other caller keeps the pair form", () => {
		expect(formatBlockDesignDiff(diff)).toContain("Added net connections:\n- gen_0/clk_out <-> mon/clk");
	});
});

describe("GP3c a pin the request names", () => {
	const diff = diffBlockDesigns(BASE, CAND);
	const pins = ["/gen_0/clk_in", "/gen_0/clk_out", "/gen_0/ready", "/gen_0/rst_n", "/gen_0/flag", "/gen_0/overflow", "/q_0/clk", "/q_1/stall", "/ref_clk"];
	it("names an existing pin the change leaves out, as a whole word, in English and Japanese", () => {
		expect(namedPinNote("Watch the overflow bit and the ready output.", pins, diff, false)).toBe("Your request mentions `overflow`; this change does not connect /gen_0/overflow.");
		expect(namedPinNote("overflow と ready を見たい", pins, diff, true)).toBe("依頼には `overflow` がありますが、この変更は /gen_0/overflow を接続していません。");
	});
	it("says nothing when the change connects it, for a part of a word, or for another case", () => {
		expect(namedPinNote("Watch the ready output.", pins, diff, false)).toBe("");
		expect(namedPinNote("Watch the overflowing queue.", pins, diff, false)).toBe("");
		expect(namedPinNote("Watch the OVERFLOW bit.", pins, diff, false)).toBe("");
		expect(namedPinNote(undefined, pins, diff, false)).toBe("");
	});
	it("a pin already on a net a new pin joins counts as connected", () => {
		// mon/probe1 joins gen_0_rst_n, which q_0/resetn and q_1/resetn were already on.
		expect(namedPinNote("Watch rst_n.", pins, diff, false)).toBe("");
	});
	it("several pins of one name are listed, up to three", () => {
		const many = ["/a/done", "/b/done", "/c/done", "/d/done"];
		expect(namedPinNote("Watch done.", many, diff, false)).toBe("Your request mentions `done`; this change does not connect /a/done, /b/done, /c/done (+1).");
	});
});

describe("GP3c a common word that is also a pin name", () => {
	it("fires: flag is a pin whose connection this change removes", () => {
		expect(namedPinNote("Show the flag.", ["/gen_0/flag"], diffBlockDesigns(BASE, CAND), false)).toBe("Your request mentions `flag`; this change does not connect /gen_0/flag.");
	});
});
