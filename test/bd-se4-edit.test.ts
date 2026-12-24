// SE4: bd_edit's list. The parser and the wording of each problem; no Vivado (the real runs are in the plan's evidence).
// Synthetic names, other IP than any user design.
import { describe, expect, it } from "vitest";
import { EDIT_TCL, editFailure, editTcl, openPinsHint, parseEditList, starSetsNote } from "../src/tools/bd_edit.ts";

describe("SE4 the list", () => {
	it("reads the four kinds of line, with comments and blank lines left out", () => {
		const parsed = parseEditList("# a probe\nadd ila probe_core\nset probe_core C_NUM_OF_PROBES 2\n\nconnect probe_core/clk <clk_main>\nconnect probe_core/probe0 /gen_0/done /gen_0/busy\ndisconnect /sink_0/S_AXIS", false);
		expect(parsed).toEqual({ ok: true, lines: [
			{ no: 2, kind: "add", args: ["ila", "probe_core"] },
			{ no: 3, kind: "set", args: ["probe_core", "C_NUM_OF_PROBES", "2"] },
			{ no: 5, kind: "connect", args: ["probe_core/clk", "<clk_main>"] },
			{ no: 6, kind: "connect", args: ["probe_core/probe0", "/gen_0/done", "/gen_0/busy"] },
			{ no: 7, kind: "disconnect", args: ["/sink_0/S_AXIS"] },
		] });
	});
	it("a value may have spaces; Tcl characters are refused", () => {
		expect(parseEditList("set pll0 CONFIG.PRIM_SOURCE No buffer", false)).toEqual({ ok: true, lines: [{ no: 1, kind: "set", args: ["pll0", "CONFIG.PRIM_SOURCE", "No buffer"] }] });
		const bad = parseEditList("add ila x[exec calc]\nconnect a/b {c}", false);
		expect(bad.ok).toBe(false);
	});
	it("every wrong line is reported together, in English and Japanese", () => {
		const text = "insert ila x\nadd ila\nset core_0 DEPTH\nconnect core_0/clk\ndisconnect";
		const en = parseEditList(text, false);
		expect(en).toEqual({ ok: false, text: [
			"bd_edit found problems in the list; nothing was run:",
			"- line 1: \"insert\" is not a kind of line. Use add, set, connect, disconnect, address or port.",
			"- line 2: add needs an IP name and a new block name: add <IP name> <new block>",
			"- line 3: set needs a block, a setting and a value: set <block> <setting> <value>",
			"- line 4: connect needs a pin and at least one more: connect <pin> <pin, wire or group path> [more...]",
			"- line 5: disconnect needs one pin: disconnect <pin>",
		].join("\n") });
		const ja = parseEditList(text, true);
		expect(ja.ok === false && ja.text.split("\n")[0]).toBe("bd_edit のリストに問題があります。何も実行していません:");
		expect(ja.ok === false && ja.text).toContain("- 1 行目: 「insert」は行の種類ではありません。add、set、connect、disconnect、address、port のどれかを使ってください。");
	});
	it("the Tcl passes the list as data only", () => {
		const parsed = parseEditList("add ila probe_core\nconnect probe_core/clk /clk_main", false);
		expect(parsed.ok && editTcl(parsed.lines)).toBe("_ed_run {{1 add {ila} {probe_core}} {2 connect {probe_core/clk} {/clk_main}}}");
	});
});

describe("SE4 problems found in Vivado", () => {
	const fail = (...lines: string[][]) => ({ ok: false as const, stage: "change" as const, text: "line 1: AB_EDIT_FAILED", edit: lines.map((l) => l.join("\t")) });
	it("a name that matches nothing gets the closest real names; two matches are both listed; a wire with two sources is refused", () => {
		const out = editFailure(fail(
			["nomatch", "3", "gen_0/dne", "/gen_0/done,/gen_0/busy,/gen_0/clk,/gen_0/data_out,/gen_0/start"],
			["ambiguous", "4", "rx", "/rx,/rx_1"],
			["sources", "5", "irq_or", "2", "/a/irq,/b/irq"],
		), false)!;
		expect(out.text).toBe([
			"bd_edit found problems in the list; nothing was changed (every line was checked):",
			"- line 3: gen_0/dne matches nothing. Closest: /gen_0/done, /gen_0/clk, /gen_0/busy, /gen_0/start, /gen_0/data_out",
			"- line 4: rx matches more than one: /rx, /rx_1. Name one of them.",
			"- line 5: the wire irq_or has 2 sources (/a/irq, /b/irq); name the pin instead.",
		].join("\n"));
		expect(out.kind).toBe("bd_edit: ambiguous, nomatch, sources");
	});
	it("a wrong count, an occupied pin and a setting without effect, in English and Japanese", () => {
		const trial = fail(["count", "2", "probe_core/SLOT_*_AXIS", "8", "6"], ["occupied", "3", "/sink_0/S_AXIS", "/src_0_M_AXIS", "/src_0/M_AXIS"], ["noeffect", "4", "/probe_core", "CONFIG.C_DATA_DEPTH", "3000", "1024"]);
		expect(editFailure(trial, false)!.text.split("\n").slice(1)).toEqual([
			"- line 2: probe_core/SLOT_*_AXIS gives 8 pins, the other side 6. The counts must match.",
			"- line 3: /sink_0/S_AXIS is already connected (net /src_0_M_AXIS, with /src_0/M_AXIS). To replace that, disconnect it first.",
			"- line 4: CONFIG.C_DATA_DEPTH of /probe_core stays 1024 after setting 3000 (Vivado did not take the value).",
		]);
		expect(editFailure(trial, true)!.text.split("\n").slice(1)).toEqual([
			"- 2 行目: probe_core/SLOT_*_AXIS は 8 本、相手側は 6 本です。数を合わせてください。",
			"- 3 行目: /sink_0/S_AXIS は既に接続されています (ネット /src_0_M_AXIS、相手 /src_0/M_AXIS)。置き換えるなら先に disconnect してください。",
			"- 4 行目: /probe_core の CONFIG.C_DATA_DEPTH を 3000 にしましたが 1024 のままです (Vivado が受け付けませんでした)。",
		]);
	});
	it("a wrong pin on a new block gets the block's real pins", () => {
		const out = editFailure(fail(["nomatch", "4", "probe_core/probe_0", "/probe_core/clk,/probe_core/probe0,/probe_core/probe1"]), false)!;
		expect(out.text).toContain("- line 4: probe_core/probe_0 matches nothing. Closest: /probe_core/probe0, /probe_core/probe1, /probe_core/clk");
	});
	it("an IP name the catalog does not have, a block that exists, and an interface joined to a single wire", () => {
		const out = editFailure(fail(["noip", "1", "ila_x"], ["exists", "2", "/gen_0"], ["mixed", "3", "/gen_0/M_AXIS", "/sink_0/rst_n"], ["toomany", "4", "/gen_0/M_AXIS"], ["notconnected", "5", "/sink_0/S_AXIS"]), false)!;
		expect(out.text.split("\n").slice(1)).toEqual([
			"- line 1: no IP named ila_x in the catalog (ip_search finds the name).",
			"- line 2: a block named /gen_0 is already in the design; choose another name.",
			"- line 3: /gen_0/M_AXIS is an interface and /sink_0/rst_n a single wire; they cannot be connected.",
			"- line 4: /gen_0/M_AXIS is an interface; it connects to exactly one other interface (use a group path for several).",
			"- line 5: /sink_0/S_AXIS is not connected, so there is nothing to disconnect.",
		]);
	});
	it("not a list failure: undefined, so bd_apply's own wording is used", () => {
		expect(editFailure({ ok: false, stage: "validate", text: "ERROR: [BD 41-758] clock pins are not connected" }, false)).toBeUndefined();
	});
});

// Fix 2: one set line for numbered settings. Checked with a concat block (IN0_WIDTH ... IN31_WIDTH, NUM_PORTS), not a
// debug core. In Vivado 2025.2 a block lists the settings of every slot, also unused ones, and takes values for them.
describe("SE4 set with a * in the setting name", () => {
	const fail = (...edit: string[][]) => ({ ok: false as const, stage: "change", text: "", edit: edit.map((e) => e.join("\t")) });
	it("is a valid line and reaches Vivado as written", () => {
		const parsed = parseEditList("add xlconcat cat_0\nset cat_0 NUM_PORTS 3\nset cat_0 IN*_WIDTH 4", false);
		expect(parsed.ok).toBe(true);
		if (parsed.ok) expect(editTcl(parsed.lines)).toBe("_ed_run {{1 add {xlconcat} {cat_0}} {2 set {cat_0} {NUM_PORTS} {3}} {3 set {cat_0} {IN*_WIDTH} {4}}}");
	});
	it("a * that matches nothing is refused with the closest real names (EN, JA)", () => {
		const raw = ["noprop", "3", "/cat_0", "CONFIG.IN*_WIDHT", "CONFIG.IN0_WIDTH,CONFIG.IN1_WIDTH,CONFIG.NUM_PORTS,CONFIG.dout_width"];
		expect(editFailure(fail(raw), false)!.text.split("\n")[1]).toBe("- line 3: /cat_0 has no setting CONFIG.IN*_WIDHT. Closest: CONFIG.IN0_WIDTH, CONFIG.IN1_WIDTH, CONFIG.dout_width, CONFIG.NUM_PORTS");
		expect(editFailure(fail(raw), true)!.text.split("\n")[1]).toBe("- 3 行目: /cat_0 に設定 CONFIG.IN*_WIDHT はありません。近い名前: CONFIG.IN0_WIDTH、CONFIG.IN1_WIDTH、CONFIG.dout_width、CONFIG.NUM_PORTS");
	});
	it("the card names the settings it changed and the ones it left, in English and Japanese", () => {
		const list = "add xlconcat cat_0\nset cat_0 NUM_PORTS 2\nset cat_0 IN*_WIDTH 4";
		const sets = ["3\t/cat_0\tIN0_WIDTH,IN1_WIDTH\tIN2_WIDTH,IN3_WIDTH,IN4_WIDTH,IN5_WIDTH,IN6_WIDTH"];
		expect(starSetsNote(sets, list, false)).toBe("Line 3 (set cat_0 IN*_WIDTH 4) changed: IN0_WIDTH, IN1_WIDTH. Left as they are, because no pin of /cat_0 has their number: 5 settings (IN2_WIDTH, IN3_WIDTH, ..., IN6_WIDTH).");
		expect(starSetsNote(sets, list, true)).toBe("3 行目 (set cat_0 IN*_WIDTH 4) で変更した設定: IN0_WIDTH、IN1_WIDTH。/cat_0 にその番号のピンがないため変えていない設定: 5 個 (IN2_WIDTH、IN3_WIDTH、…、IN6_WIDTH)。");
		expect(starSetsNote(["3\t/cat_0\tIN0_WIDTH\t"], list, false)).toBe("Line 3 (set cat_0 IN*_WIDTH 4) changed: IN0_WIDTH.");
	});
	it("covers only settings the block has then, and only the numbers its pins have", () => {
		expect(EDIT_TCL).toContain("AB_EDIT_SET");
		expect(EDIT_TCL).toContain("proc _ed_inuse");
	});
});

describe("SE4 the forms the app itself invites", () => {
	it("set NAME=value and NAME = value mean set NAME value; add ip <IP> <block> means add <IP> <block>; a value may contain =", () => {
		const parsed = parseEditList("add ip axis_switch sw_0\nset sw_0 NUM_MI=3\nset sw_0 TDATA_NUM_BYTES = 4\nset sw_0 TUSER_WIDTH =2\nset pll_0 CONFIG.PRIM_SOURCE=No buffer\nset gen_0 MODE a=b", false);
		expect(parsed).toEqual({ ok: true, lines: [
			{ no: 1, kind: "add", args: ["axis_switch", "sw_0"] },
			{ no: 2, kind: "set", args: ["sw_0", "NUM_MI", "3"] },
			{ no: 3, kind: "set", args: ["sw_0", "TDATA_NUM_BYTES", "4"] },
			{ no: 4, kind: "set", args: ["sw_0", "TUSER_WIDTH", "2"] },
			{ no: 5, kind: "set", args: ["pll_0", "CONFIG.PRIM_SOURCE", "No buffer"] },
			{ no: 6, kind: "set", args: ["gen_0", "MODE", "a=b"] },
		] });
	});
	it("an unclear line is still refused, with the corrected line, in English and Japanese", () => {
		const text = "set sw_0 NUM_MI=\nset sw_0 =3\nset NUM_MI=3\nadd ip axis_switch";
		expect(parseEditList(text, false)).toEqual({ ok: false, text: [
			"bd_edit found problems in the list; nothing was run:",
			"- line 1: write the setting without =, as set <block> <setting> <value>: set sw_0 NUM_MI <value>",
			"- line 2: write the setting without =, as set <block> <setting> <value>: set sw_0 <setting> 3",
			"- line 3: write the setting without =, as set <block> <setting> <value>: set <block> NUM_MI 3",
			"- line 4: add needs an IP name and a new block name: add axis_switch <new block>",
		].join("\n") });
		expect(parseEditList(text, true)).toEqual({ ok: false, text: [
			"bd_edit のリストに問題があります。何も実行していません:",
			"- 1 行目: 設定は = を付けずに set <ブロック> <設定> <値> と書いてください: set sw_0 NUM_MI <値>",
			"- 2 行目: 設定は = を付けずに set <ブロック> <設定> <値> と書いてください: set sw_0 <設定> 3",
			"- 3 行目: 設定は = を付けずに set <ブロック> <設定> <値> と書いてください: set <ブロック> NUM_MI 3",
			"- 4 行目: IP 名と新しいブロック名が必要です: add axis_switch <新しいブロック>",
		].join("\n") });
	});
});

describe("SE4 an IP named twice on an add line", () => {
	const vlnv = "xilinx.com:ip:axis_switch:1.1";
	it("a short name followed by the same IP's full name and a block name is one add", () => {
		for (const line of [`add ip axis_switch ${vlnv} sw_0`, `add axis_switch ${vlnv} sw_0`]) expect(parseEditList(line, false), line).toEqual({ ok: true, lines: [{ no: 1, kind: "add", args: [vlnv, "sw_0"] }] });
	});
	it("a full IP name is never taken as the block's name: the refusal shows the corrected line, in English and Japanese", () => {
		for (const line of [`add ip axis_switch ${vlnv}`, `add axis_switch ${vlnv}`]) {
			expect(parseEditList(line, false), line).toEqual({ ok: false, text: `bd_edit found problems in the list; nothing was run:\n- line 1: ${vlnv} is an IP name, not a name for the new block: add ${vlnv} <new block>` });
			expect(parseEditList(line, true), line).toEqual({ ok: false, text: `bd_edit のリストに問題があります。何も実行していません:\n- 1 行目: ${vlnv} は IP 名で、新しいブロックの名前ではありません: add ${vlnv} <新しいブロック>` });
		}
	});
	it("two different IPs on one line are refused, not guessed", () => {
		const parsed = parseEditList(`add ip axis_dwidth_converter ${vlnv} sw_0`, false);
		expect(parsed.ok).toBe(false);
	});
});

describe("SE4 a missing pin whose closest pin has another type", () => {
	const fail = (...edit: string[][]) => ({ ok: false as const, stage: "change", text: "", edit: edit.map((e) => e.join("\t")) });
	const base = ["newpin", "4", "/probe_core/SLOT_2_AXIS", "/probe_core", "/probe_core/SLOT_2_AXI,/probe_core/clk", "probe_ip", "N_TAPS=3"];
	it("names the set line for the type in the same refusal, in English and Japanese", () => {
		const raw = [...base, "/probe_core/SLOT_2_AXI", "xilinx.com:interface:aximm_rtl:1.0", "/gen_0/M_AXIS", "xilinx.com:interface:axis_rtl:1.0", "/probe_core|C_TAP_2_KIND|xilinx.com:interface:axis_rtl:1.0"];
		expect(editFailure(fail(raw), false)!.text.split("\n")[1]).toBe("- line 4: /probe_core/SLOT_2_AXIS matches nothing. Closest: /probe_core/SLOT_2_AXI, /probe_core/clk. /probe_core is new in this list and has its default settings; a setting (such as a count) may make the pin you want (its count settings: set probe_core N_TAPS <number> (now 3)); ip_params probe_ip lists them all. Add that set line to this list. The closest pin /probe_core/SLOT_2_AXI is xilinx.com:interface:aximm_rtl:1.0, but /gen_0/M_AXIS is xilinx.com:interface:axis_rtl:1.0. This setting has the pin's type; to change it, add to the list: set probe_core C_TAP_2_KIND xilinx.com:interface:axis_rtl:1.0. The pin may get a new name then (bd_edit lists the block's pins), so send the whole list again.");
		expect(editFailure(fail(raw), true)!.text.split("\n")[1]).toBe("- 4 行目: /probe_core/SLOT_2_AXIS に一致するものがありません。近い名前: /probe_core/SLOT_2_AXI、/probe_core/clk。/probe_core はこのリストで追加したので既定の設定です。設定 (数など) で目的のピンができることがあります (数の設定: set probe_core N_TAPS <数> (今は 3))。ip_params probe_ip ですべて一覧できます。その set の行をこのリストに入れてください。近いピン /probe_core/SLOT_2_AXI は xilinx.com:interface:aximm_rtl:1.0 ですが、/gen_0/M_AXIS は xilinx.com:interface:axis_rtl:1.0 です。次の設定がこのピンの種類を持っています。変えるにはリストに追加してください: set probe_core C_TAP_2_KIND xilinx.com:interface:axis_rtl:1.0。ピンの名前が変わることがあります (bd_edit がブロックのピンを示します)。リスト全体をもう一度送ってください。");
	});
	it("a block that is not a debug core: says that no setting can change the type", () => {
		const raw = ["newpin", "2", "/sw_0/M00_AXI", "/sw_0", "/sw_0/M00_AXIS,/sw_0/M01_AXIS", "axis_switch", "NUM_MI=2", "/sw_0/M00_AXIS", "xilinx.com:interface:axis_rtl:1.0", "/cpu_0/M_AXI", "xilinx.com:interface:aximm_rtl:1.0", "-"];
		expect(editFailure(fail(raw), false)!.text).toContain("Add that set line to this list. The closest pin /sw_0/M00_AXIS is xilinx.com:interface:axis_rtl:1.0, but /cpu_0/M_AXI is xilinx.com:interface:aximm_rtl:1.0. No setting of either block has one of these types, so a set line cannot change them.");
		expect(editFailure(fail(raw), true)!.text).toContain("近いピン /sw_0/M00_AXIS は xilinx.com:interface:axis_rtl:1.0 ですが、/cpu_0/M_AXI は xilinx.com:interface:aximm_rtl:1.0 です。どちらのブロックの設定にもこの種類はないため、set の行では変えられません。");
		// Without that pin the refusal is as before.
		expect(editFailure(fail(raw.slice(0, 7)), false)!.text).not.toContain("closest pin");
	});
	it("reads the closest pin with the same number and the other end in Vivado, and sets nothing", () => {
		expect(EDIT_TCL).toContain("proc _ed_pretype");
		expect(EDIT_TCL).toContain("set ::_ed_other");
		const body = EDIT_TCL.slice(EDIT_TCL.indexOf("proc _ed_quiet"), EDIT_TCL.indexOf("# Occupied"));
		expect(body).toContain("proc _ed_pretype");
		expect(body).not.toMatch(/set_property|connect_bd|create_bd/);
	});
});

describe("SE4 a block that is not in the design", () => {
	const fail = (...edit: string[][]) => ({ ok: false as const, stage: "change", text: "", edit: edit.map((e) => e.join("\t")) });
	it("says the block is missing and that a failed list kept nothing, in English and Japanese", () => {
		const raw = ["noblock", "2", "probe_core/clk", "/probe_core", "/gen_0,/sink_0,/pll_0"];
		expect(editFailure(fail(raw), false)!.text.split("\n")[1]).toBe("- line 2: there is no block /probe_core in the design (blocks: /gen_0, /sink_0, /pll_0). A list that failed changed nothing, so a block it added is not there: put its add line in this list.");
		expect(editFailure(fail(raw), true)!.text.split("\n")[1]).toBe("- 2 行目: デザインにブロック /probe_core はありません (ブロック: /gen_0、/sink_0、/pll_0)。失敗したリストは何も変えないので、そこで add したブロックもありません。このリストに add の行を入れてください。");
	});
	it("a pin missing on a block this list adds points at the settings that make pins, in English and Japanese", () => {
		const raw = ["newpin", "4", "/probe_core/SLOT_2_AXI", "/probe_core", "/probe_core/SLOT_0_AXI,/probe_core/clk", "probe_ip", "N_TAPS=1;NUM_LANES=1"];
		expect(editFailure(fail(raw), false)!.text.split("\n")[1]).toBe("- line 4: /probe_core/SLOT_2_AXI matches nothing. Closest: /probe_core/SLOT_0_AXI, /probe_core/clk. /probe_core is new in this list and has its default settings; a setting (such as a count) may make the pin you want (its count settings: set probe_core N_TAPS <number> (now 1); set probe_core NUM_LANES <number> (now 1)); ip_params probe_ip lists them all. Add that set line to this list.");
		expect(editFailure(fail(raw), true)!.text.split("\n")[1]).toBe("- 4 行目: /probe_core/SLOT_2_AXI に一致するものがありません。近い名前: /probe_core/SLOT_0_AXI、/probe_core/clk。/probe_core はこのリストで追加したので既定の設定です。設定 (数など) で目的のピンができることがあります (数の設定: set probe_core N_TAPS <数> (今は 1)、set probe_core NUM_LANES <数> (今は 1))。ip_params probe_ip ですべて一覧できます。その set の行をこのリストに入れてください。");
		expect(EDIT_TCL).toContain("_ed_say newpin");
		// Without a count the line still points at ip_params.
		expect(editFailure(fail(raw.slice(0, 6)), false)!.text).toContain("may make the pin you want; ip_params probe_ip lists them all. Add");
	});
	it("checks the block before the pin in Vivado", () => {
		expect(EDIT_TCL).toContain("_ed_say noblock");
	});
});

describe("SE4 a connection Vivado did not make", () => {
	const fail = (...edit: string[][]) => ({ ok: false as const, stage: "change", text: "", edit: edit.map((e) => e.join("\t")) });
	it("is a problem of the list, with both interface types, in English and Japanese", () => {
		// Vivado 2025.2 only warns (BD 41-177) when two interface types differ, and makes no connection.
		const raw = ["notmade", "5", "/probe_core/SLOT_0_AXI", "/gen_0/M_AXIS", "xilinx.com:interface:aximm_rtl:1.0", "xilinx.com:interface:axis_rtl:1.0"];
		expect(editFailure(fail(raw), false)!.text.split("\n")[1]).toBe("- line 5: Vivado did not connect /probe_core/SLOT_0_AXI (xilinx.com:interface:aximm_rtl:1.0) with /gen_0/M_AXIS (xilinx.com:interface:axis_rtl:1.0): the interface types differ.");
		expect(editFailure(fail(raw), true)!.text.split("\n")[1]).toBe("- 5 行目: Vivado は /probe_core/SLOT_0_AXI (xilinx.com:interface:aximm_rtl:1.0) と /gen_0/M_AXIS (xilinx.com:interface:axis_rtl:1.0) を接続しませんでした: インターフェースの種類が違います。");
		expect(editFailure(fail(["notmade", "6", "/a/x", "/b/y"]), false)!.text.split("\n")[1]).toBe("- line 6: Vivado did not connect /a/x with /b/y (see its warnings in the log).");
	});
	// Fix 1: a setting of the block whose value is the refused pin's type is the fix, written out with the other type.
	// Read in Vivado 2025.2: C_SLOT_0_INTF_TYPE = xilinx.com:interface:aximm_rtl:1.0, the VLNV of SLOT_0_AXI, and changing
	// it renames the pin to SLOT_0_AXIS. No other common IP keeps an interface type in a setting, so this one is made up.
	const AXIMM = "xilinx.com:interface:aximm_rtl:1.0", AXIS = "xilinx.com:interface:axis_rtl:1.0";
	it("names the set line that changes the pin's type, and that the pin may be renamed (EN, JA)", () => {
		const raw = ["notmade", "5", "/tap_0/PORT_1_AXI", "/gen_0/M_AXIS", AXIMM, AXIS, "/tap_0|C_PORT_1_IF|" + AXIS];
		expect(editFailure(fail(raw), false)!.text.split("\n")[1]).toBe(`- line 5: Vivado did not connect /tap_0/PORT_1_AXI (${AXIMM}) with /gen_0/M_AXIS (${AXIS}): the interface types differ. This setting has the pin's type; to change it, add to the list: set tap_0 C_PORT_1_IF ${AXIS}. The pin may get a new name then (bd_edit lists the block's pins), so send the whole list again.`);
		expect(editFailure(fail(raw), true)!.text.split("\n")[1]).toBe(`- 5 行目: Vivado は /tap_0/PORT_1_AXI (${AXIMM}) と /gen_0/M_AXIS (${AXIS}) を接続しませんでした: インターフェースの種類が違います。次の設定がこのピンの種類を持っています。変えるにはリストに追加してください: set tap_0 C_PORT_1_IF ${AXIS}。ピンの名前が変わることがあります (bd_edit がブロックのピンを示します)。リスト全体をもう一度送ってください。`);
	});
	it("lists every matching setting when it is unclear which one is the pin's", () => {
		const raw = ["notmade", "2", "/tap_0/MON_AXI", "/gen_0/M_AXIS", AXIMM, AXIS, `/tap_0|C_A_IF|${AXIS};/tap_0|C_B_IF|${AXIS}`];
		expect(editFailure(fail(raw), false)!.text.split("\n")[1]).toContain(`These settings have the pin's type; to change it, add to the list one of: set tap_0 C_A_IF ${AXIS}; set tap_0 C_B_IF ${AXIS}. The pin may`);
	});
	it("says so when no setting has the type", () => {
		const raw = ["notmade", "2", "/fifo_0/S_AXIS", "/dma_0/M_AXI", AXIS, AXIMM, "-"];
		expect(editFailure(fail(raw), false)!.text.split("\n")[1]).toBe(`- line 2: Vivado did not connect /fifo_0/S_AXIS (${AXIS}) with /dma_0/M_AXI (${AXIMM}): the interface types differ. No setting of either block has one of these types, so a set line cannot change them.`);
		expect(editFailure(fail(raw), true)!.text.split("\n")[1]).toBe(`- 2 行目: Vivado は /fifo_0/S_AXIS (${AXIS}) と /dma_0/M_AXI (${AXIMM}) を接続しませんでした: インターフェースの種類が違います。どちらのブロックの設定にもこの種類はないため、set の行では変えられません。`);
	});
	it("reads the settings from the real block in Vivado", () => {
		expect(EDIT_TCL).toContain("proc _ed_typefix");
		// Vivado 2025.2 refuses some pairs of different types with an error, not a warning: the same refusal then.
		expect(EDIT_TCL).toMatch(/connect_bd_intf_net \[_ed_obj \$a\] \[_ed_obj \$b\]\} e\]\} \{\n\s+if \{\$ta ne \$tb\} \{ _ed_say notmade/);
	});
	it("is checked after every connect in Vivado", () => {
		expect(EDIT_TCL).toContain("_ed_say notmade");
	});
});

describe("SE4 open clock and reset are named, not connected", () => {
	it("names the clock and reset the connected streams use, or says none does", () => {
		const hints = ["clock\t/probe_core/clk\t/pll/clk_out2", "reset\t/probe_core/resetn\t/rst_sys/peripheral_aresetn", "clock\t/flag_core/clk\t"];
		expect(openPinsHint(hints, false)).toBe([
			"- /probe_core/clk: the streams connected to this block use /pll/clk_out2 (connect probe_core/clk /pll/clk_out2).",
			"- /probe_core/resetn: the streams connected to this block use /rst_sys/peripheral_aresetn (connect probe_core/resetn /rst_sys/peripheral_aresetn).",
			"- /flag_core/clk: no connected stream names a clock; choose one from bd_info.",
		].join("\n"));
		expect(openPinsHint(hints, true).split("\n")[0]).toBe("- /probe_core/clk: このブロックにつないだストリームは /pll/clk_out2 を使っています (connect probe_core/clk /pll/clk_out2)。");
	});
});

describe("SE4 a watched stream's net on the card", () => {
	it("names the net, not the get_bd_intf_nets command write_bd_tcl uses for a monitor", async () => {
		const { diffBlockDesigns, formatBlockDesignChanges } = await import("../src/fpga/bd-connectivity.ts");
		const base = `proc create_root_design { parentCell } {
  set gen_0 [ create_bd_cell -type ip -vlnv vendor:ip:gen:1.0 gen_0 ]
  set sink_0 [ create_bd_cell -type ip -vlnv vendor:ip:sink:1.0 sink_0 ]
  connect_bd_intf_net -intf_net gen_0_M_AXIS [get_bd_intf_pins gen_0/M_AXIS] [get_bd_intf_pins sink_0/S_AXIS]
}
`;
		const cand = base.replace("}\n", `  set mon [ create_bd_cell -type ip -vlnv vendor:ip:mon:1.0 mon ]
  connect_bd_intf_net -intf_net [get_bd_intf_nets gen_0_M_AXIS] [get_bd_intf_pins gen_0/M_AXIS] [get_bd_intf_pins mon/SLOT_0_AXIS]
}
`);
		const text = formatBlockDesignChanges(diffBlockDesigns(base, cand), false);
		expect(text).toContain("mon/SLOT_0_AXIS <- interface net gen_0_M_AXIS (gen_0/M_AXIS, sink_0/S_AXIS)");
		expect(text).not.toContain("get_bd_intf_nets");
	});
});
