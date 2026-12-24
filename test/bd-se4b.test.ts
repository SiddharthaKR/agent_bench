// SE4b: address auto, add module and port in bd_edit's list, and addresses in the difference. No Vivado.
// Synthetic names and files only.
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { editNotes, editTcl, parseEditList, resolveModules } from "../src/tools/bd_edit.ts";
import { diffBlockDesigns, formatBlockDesignChanges } from "../src/fpga/bd-connectivity.ts";

describe("SE4b the new lines", () => {
	it("reads address auto, add module and port", () => {
		expect(parseEditList("address auto\nadd module pulse_gen pg0\nport out led_ok\nport in sw 4", false)).toEqual({ ok: true, lines: [
			{ no: 1, kind: "address", args: ["auto"] },
			{ no: 2, kind: "module", args: ["pulse_gen", "pg0"] },
			{ no: 3, kind: "port", args: ["out", "led_ok"] },
			{ no: 4, kind: "port", args: ["in", "sw", "4"] },
		] });
	});
	it("refuses a wrong form of each, in English and Japanese", () => {
		const text = "address 0x4000\nadd module pulse_gen\nport up x\nport in a/b\nport out y 0";
		const en = parseEditList(text, false);
		expect(en.ok === false && en.text.split("\n").slice(1)).toEqual([
			"- line 1: the only address line is address auto: address auto",
			"- line 2: add module needs a Verilog module name and a new block name: add module <Verilog module> <new block>",
			"- line 3: port needs a direction (in or out), a name without /, and a width (a number from 1) if wider than one bit: port <in|out> <name> [width]",
			"- line 4: port needs a direction (in or out), a name without /, and a width (a number from 1) if wider than one bit: port <in|out> <name> [width]",
			"- line 5: port needs a direction (in or out), a name without /, and a width (a number from 1) if wider than one bit: port <in|out> <name> [width]",
		]);
		const ja = parseEditList(text, true);
		expect(ja.ok === false && ja.text.split("\n")[1]).toBe("- 1 行目: 書けるのは address auto だけです: address auto");
	});
});

describe("SE4b add module finds its file", () => {
	let ws = "";
	beforeEach(async () => {
		ws = await mkdtemp(path.join(os.tmpdir(), "se4b-"));
		await mkdir(path.join(ws, "hdl"), { recursive: true });
		await mkdir(path.join(ws, "prj", "prj.gen"), { recursive: true });
		await writeFile(path.join(ws, "hdl", "pulse_gen.v"), "module pulse_gen (input clk, output q);\nendmodule\n");
		await writeFile(path.join(ws, "hdl", "edge_det.sv"), "module edge_det (input logic clk);\nendmodule\n");
		await writeFile(path.join(ws, "hdl", "twice_a.v"), "module twice (input a);\nendmodule\n");
		await writeFile(path.join(ws, "hdl", "twice_b.v"), "module twice (input a);\nendmodule\n");
		await writeFile(path.join(ws, "prj", "prj.gen", "pulse_gen.v"), "module pulse_gen (input clk, output q);\nendmodule\n");
	});
	afterEach(async () => { await rm(ws, { recursive: true, force: true }); });
	const lines = (text: string) => { const p = parseEditList(text, false); if (!p.ok) throw new Error(p.text); return p.lines; };

	it("one Verilog file outside the project is added by its path; generated folders are skipped", async () => {
		const out = await resolveModules(lines("add module pulse_gen pg0"), ws, [], false);
		const file = path.resolve(ws, "hdl", "pulse_gen.v").replace(/\\/g, "/");
		expect(out).toEqual({ ok: true, added: ["hdl/pulse_gen.v"], lines: [{ no: 1, kind: "module", args: ["pulse_gen", "pg0", file] }] });
		expect(out.ok && editTcl(out.lines)).toBe(`_ed_run {{1 module {pulse_gen} {pg0} {${file}}}}`);
	});
	it("a file the project has stays as it is", async () => {
		const out = await resolveModules(lines("add module pulse_gen pg0"), ws, [path.join(ws, "hdl", "pulse_gen.v")], false);
		expect(out).toEqual({ ok: true, added: [], lines: [{ no: 1, kind: "module", args: ["pulse_gen", "pg0", ""] }] });
	});
	it("SystemVerilog, two files and none are refused together, in English and Japanese", async () => {
		const text = "add module edge_det e0\nadd module twice t0\nadd module pulse_gn p1";
		const en = await resolveModules(lines(text), ws, [], false);
		expect(en.ok === false && en.text.split("\n")).toEqual([
			"bd_edit found problems in the list; nothing was run:",
			"- line 1: edge_det is in hdl/edge_det.sv, which is not Verilog (.v). Vivado does not take SystemVerilog as the top file of a module block. Write a small Verilog wrapper that instantiates it, then add the wrapper.",
			"- line 2: more than one Verilog file defines module twice: hdl/twice_a.v, hdl/twice_b.v. Keep one.",
			"- line 3: no Verilog file in the open folder defines module pulse_gn. Modules there: pulse_gen, edge_det, twice",
		]);
		const ja = await resolveModules(lines(text), ws, [], true);
		expect(ja.ok === false && ja.text.split("\n")[1]).toBe("- 1 行目: edge_det は hdl/edge_det.sv にあり、Verilog (.v) ではありません。Vivado はモジュールブロックの最上位に SystemVerilog を受け付けません。それをインスタンス化する小さな Verilog ラッパーを書き、そのラッパーを追加してください。");
	});
	it("the card names the files and says a new outside pin needs a location", () => {
		const notes = editNotes(lines("port out led_ok\nport in sw 4"), ["hdl/pulse_gen.v"], false);
		expect(notes).toEqual([
			"Files this change adds to the project (from the open folder): hdl/pulse_gen.v",
			"New outside pins /led_ok, /sw: give each its location in the constraints file (.xdc), and add it to a hand-written top-level wrapper if the project has one. The app does not choose a location.",
		]);
		expect(editNotes(lines("port out led_ok"), [], true)).toEqual(["新しい外部ピン /led_ok: 制約ファイル (.xdc) でそれぞれのピン位置を指定してください。手書きの最上位ラッパーがあれば、そこにも追加が必要です。アプリは位置を決めません。"]);
		expect(editNotes(lines("address auto"), [], false)).toEqual([]);
	});
});

describe("SE4b addresses in the difference", () => {
	const design = (addr: string) => `proc create_root_design { parentCell } {
  set cpu [ create_bd_cell -type ip -vlnv vendor:ip:cpu:1.0 cpu ]
  set gpio_0 [ create_bd_cell -type ip -vlnv vendor:ip:gpio:1.0 gpio_0 ]
  set timer_0 [ create_bd_cell -type ip -vlnv vendor:ip:timer:1.0 timer_0 ]
${addr}}
create_root_design ""
`;
	const gpio = "  assign_bd_address -offset 0x40000000 -range 0x00010000 -target_address_space [get_bd_addr_spaces cpu/Data] [get_bd_addr_segs gpio_0/S_AXI/Reg] -force\n";
	const timer = "  assign_bd_address -offset 0x40010000 -range 0x00010000 -target_address_space [get_bd_addr_spaces cpu/Data] [get_bd_addr_segs timer_0/S_AXI/Reg] -force\n";
	it("a change that only gives addresses is a change, with each address, its range and who reaches it", () => {
		const diff = diffBlockDesigns(design(gpio), design(gpio + timer));
		expect(diff.hasChanges).toBe(true);
		expect(formatBlockDesignChanges(diff, false)).toBe("Block design changed compared to baseline:\nNew addresses:\n- /timer_0/S_AXI/Reg: 0x40010000, range 0x10000, reached from /cpu/Data");
		expect(formatBlockDesignChanges(diff, true)).toBe("ブロックデザインの変更:\n新しいアドレス:\n- /timer_0/S_AXI/Reg: 0x40010000、範囲 0x10000、/cpu/Data から");
	});
	it("a moved address is found", () => {
		const diff = diffBlockDesigns(design(gpio), design(gpio.replace("0x40000000", "0x41000000")));
		expect(diff.movedAddresses?.map((m) => [m.before.offsetHex, m.after.offsetHex])).toEqual([["0x40000000", "0x41000000"]]);
		expect(diffBlockDesigns(design(gpio), design(gpio)).hasChanges).toBe(false);
	});
});
