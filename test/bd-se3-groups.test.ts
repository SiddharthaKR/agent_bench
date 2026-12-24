// SE3: streams between the same two blocks, one line per group, from the raw stream data bd_info's Tcl writes.
// Synthetic designs with other IP and other names than any user design.
import { describe, expect, it } from "vitest";
import { streamGroups } from "../src/fpga/bd-stream-groups.ts";

const T = (...cols: string[]) => cols.join("\t");
const end = (pin: string, clk = "", clkNet = "", clkDrv = "", rst = "", rstNet = "", rstDrv = "") => T("E", pin, clk, clkNet, clkDrv, rst, rstNet, rstDrv);
const clocked = (pin: string, cell: string) => end(pin, `${cell}/aclk`, "core_clk", "/pll/clk_out2", `${cell}/aresetn`, "sys_rstn", "/rst_sys/peripheral_aresetn");

// Four streams in order, one single stream with an unclear clock, and two groups from one block whose names share a pattern.
const RAW = [
	T("P", "/splitter", "M00_AXIS M01_AXIS M02_AXIS M03_AXIS S_AXIS"),
	T("P", "/merge", "S00_AXIS S01_AXIS S02_AXIS S03_AXIS M_AXIS"),
	...[0, 1, 2, 3].flatMap((i) => [T("S", `/splitter_M0${i}_AXIS`, `/splitter/M0${i}_AXIS`, `/merge/S0${i}_AXIS`, ""), clocked(`/splitter/M0${i}_AXIS`, "/splitter"), clocked(`/merge/S0${i}_AXIS`, "/merge")]),
	T("P", "/gen", "M_AXIS"), T("P", "/sink", "S_AXIS"),
	T("S", "/gen_M_AXIS", "/gen/M_AXIS", "/sink/S_AXIS", "/watch/SLOT_0_AXIS"), clocked("/gen/M_AXIS", "/gen"), end("/sink/S_AXIS"),
	T("P", "/bc", "M00_AXIS M01_AXIS M02_AXIS M03_AXIS M10_AXIS"), T("P", "/cmb_a", "S00_AXIS S01_AXIS"), T("P", "/cmb_b", "S00_AXIS S01_AXIS S02_AXIS"),
	...[["M00_AXIS", "/cmb_a/S00_AXIS"], ["M02_AXIS", "/cmb_a/S01_AXIS"], ["M01_AXIS", "/cmb_b/S00_AXIS"], ["M03_AXIS", "/cmb_b/S01_AXIS"], ["M10_AXIS", "/cmb_b/S02_AXIS"]]
		.flatMap(([m, s]) => [T("S", `/bc_${m}`, `/bc/${m}`, s!, ""), clocked(`/bc/${m}`, "/bc"), end(s!, `${s!.split("/")[1] === "cmb_a" ? "/cmb_a" : "/cmb_b"}/aclk`, "slow_clk", "/pll/clk_out1", "", "", "")]),
].join("\n");

describe("SE3 stream groups", () => {
	const lines = streamGroups(RAW, false).split("\n");
	it("puts streams between the same two blocks on one line, with a * path that matches exactly those streams", () => {
		expect(lines[0]).toBe("== Stream groups (streams between the same two blocks; a * path matches exactly the streams of its group)");
		expect(lines).toContain("- 4 streams: /splitter/M0*_AXIS -> /merge/S0*_AXIS; clock /pll/clk_out2 (net core_clk); reset /rst_sys/peripheral_aresetn (net sys_rstn)");
	});
	it("a single stream is a group of one, and an unclear clock or reset is said, not guessed; a monitor is named", () => {
		expect(lines).toContain("- 1 stream: /gen/M_AXIS -> /sink/S_AXIS (also watched by /watch/SLOT_0_AXIS); clock not clear (no clock pin names /sink/S_AXIS); reset not clear (no clock pin names /sink/S_AXIS)");
	});
	it("when a * path would match more than its group, the streams are listed in natural order (2 before 10)", () => {
		expect(lines).toContain("- 2 streams: /bc/M00_AXIS -> /cmb_a/S00_AXIS, /bc/M02_AXIS -> /cmb_a/S01_AXIS; clock /pll/clk_out2 (net core_clk) at the source, /pll/clk_out1 (net slow_clk) at the sink; reset not clear (no reset is named for /cmb_a/S00_AXIS)");
		expect(lines).toContain("- 3 streams: /bc/M01_AXIS -> /cmb_b/S00_AXIS, /bc/M03_AXIS -> /cmb_b/S01_AXIS, /bc/M10_AXIS -> /cmb_b/S02_AXIS; clock /pll/clk_out2 (net core_clk) at the source, /pll/clk_out1 (net slow_clk) at the sink; reset not clear (no reset is named for /cmb_b/S00_AXIS)");
	});
	it("Japanese", () => {
		const ja = streamGroups(RAW, true).split("\n");
		expect(ja[0]).toBe("== ストリームのグループ (同じ 2 つのブロック間のストリーム。* のパスはそのグループのストリームだけに一致します)");
		expect(ja).toContain("- 4 本: /splitter/M0*_AXIS -> /merge/S0*_AXIS; クロック /pll/clk_out2 (ネット core_clk); リセット /rst_sys/peripheral_aresetn (ネット sys_rstn)");
		expect(ja).toContain("- 1 本: /gen/M_AXIS -> /sink/S_AXIS (/watch/SLOT_0_AXIS も観測); クロック不明 (/sink/S_AXIS を指すクロックピンがありません); リセット不明 (/sink/S_AXIS を指すクロックピンがありません)");
	});
	it("a clock or reset pin that is not connected is not clear either", () => {
		const raw = [T("P", "/q", "M_AXIS"), T("P", "/r", "S_AXIS"), T("S", "/q_M_AXIS", "/q/M_AXIS", "/r/S_AXIS", ""), end("/q/M_AXIS", "/q/clk", "", "", "/q/rst_n", "rn", "/por/rst_n"), end("/r/S_AXIS", "/r/clk", "", "", "/r/rst_n", "", "")].join("\n");
		expect(streamGroups(raw, false)).toContain("- 1 stream: /q/M_AXIS -> /r/S_AXIS; clock not clear (/q/clk is not connected); reset not clear (/r/rst_n is not connected)");
		expect(streamGroups(raw, true)).toContain("クロック不明 (/q/clk が接続されていません); リセット不明 (/r/rst_n が接続されていません)");
	});
	it("no streams, no section", () => {
		expect(streamGroups("", false)).toBe("");
	});
});
