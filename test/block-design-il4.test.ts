// IL4: bd_info and bd_apply on synthetic Vivado projects with a fake Vivado. The fake reads the generated script, keeps
// its block design as "cell <name> <vlnv>" lines and writes write_bd_tcl-style scripts, so the real diff is exercised.
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import os from "node:os";
import { pathToFileURL } from "node:url";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { bdApply, bdEdit, bdInfo, missingAddresses, blockDesignProjects, refusedBdCommands, SAFE_BD_TCL, sweepStaleCopies, withBlockDesignTools, tclHints } from "../src/tools/block_design.ts";
import { vivadoBuild } from "../src/tools/vivado_build.ts";
import { BdVivado } from "../src/tools/bd_vivado.ts";
import { createSession } from "../src/session.ts";
import type { Session } from "../src/shared/engine.ts";
import type { SessionEvent } from "../src/shared/api.ts";
import { realExec } from "../src/tools/exec.ts";
import type { ToolContext, ToolSpec } from "../src/types.ts";

const FAKE = String.raw`const fs = require("fs"), path = require("path");
const a = process.argv.slice(2);
if (a[a.indexOf("-mode") + 1] === "tcl") { require("./session.cjs"); return; }
const script = fs.readFileSync(a[a.indexOf("-source") + 1], "utf8");
fs.appendFileSync(path.join(__dirname, "calls.log"), (script.includes("AB_STEP_reopen") ? "copy" : script.includes("AB_STEP_open") ? "project" : "info") + "\n");
const braces = (re) => [...script.matchAll(re)].map((m) => m[1]);
const bd = braces(/open_bd_design \{([^}]+)\}/g)[0];
const tcl = (cells) => "proc create_root_design { parentCell } {\n" + cells.map(([n, v]) => "  set " + n + " [ create_bd_cell -type ip -vlnv " + v + " " + n + " ]\n").join("") + "}\ncreate_root_design \"\"\n";
const read = () => fs.readFileSync(bd, "utf8").split("\n").filter(Boolean).map((l) => l.split(" ").slice(1));
if (!script.includes("AB_STEP_open")) {
  fs.mkdirSync("reports", { recursive: true });
  fs.writeFileSync("reports/bd_info.txt", "Block design: " + path.basename(bd, ".bd") + "\n== Cells\n" + read().map(([n, v]) => "/" + n + "  " + v).join("\n") + "\n== AXI4-Stream nets\n/src_0_M_AXIS  from /src_0/M_AXIS\n");
  if (script.includes("bd_streams.txt")) fs.writeFileSync("reports/bd_streams.txt", ["P\t/src_0\tM_AXIS", "P\t/core_0\tSLOT_0_AXIS SLOT_1_AXIS", "S\t/src_0_M_AXIS\t/src_0/M_AXIS\t/core_0/SLOT_0_AXIS\t", "E\t/src_0/M_AXIS\t/src_0/clk\tclk_net\t/clk_in\t/src_0/resetn\trst_net\t/rst_in", "E\t/core_0/SLOT_0_AXIS\t/core_0/clk\tclk_net\t/clk_in\t/core_0/resetn\trst_net\t/rst_in"].join("\n") + "\n");
  console.log("Wrote reports/bd_info.txt");
  process.exit(0);
}
const writes = braces(/write_bd_tcl -force \{([^}]+)\}/g);
const change = fs.readFileSync(braces(/open \{([^}]+)\} r/g)[0], "utf8");
const cells = read();
fs.writeFileSync(writes[0], tcl(cells));
if (change.includes("WARN_CRIT")) console.log("CRITICAL WARNING: [BD 41-1] before the change, from opening the project");
if (change.includes("NAMED_PIN") && script.includes("AB_PINS")) console.log("AB_PINS /src_0/clk,/src_0/done,/src_0/resetn");
console.log("AB_STEP_change");
if (change.includes("WARN_CRIT")) console.log("CRITICAL WARNING: [BD 41-2559] AXI interface port /S_0 is not associated to any clock port.");
// SE4b: like Vivado's validation of a design whose new slave has no address, next to an old one that has none either.
if (change.includes("NO_ADDRESS")) { console.log("CRITICAL WARNING: [BD 41-1356] Address block </mon_0/S_AXI/Reg> is not mapped into </cpu_0/Data>. Please use Address Editor to either map or exclude it."); console.log("CRITICAL WARNING: [BD 41-1356] Slave segment </src_0/S_AXI/Reg> is not assigned into address space </cpu_0/Data>. Please use Address Editor to either assign or exclude it."); }
if (change.includes("FAIL_CHANGE")) { console.log('AB_ERROR change line 2: invalid command name "bogus"'); process.exit(2); }
// Like Vivado: an empty lookup is reported with the block's pins only by a script that has the lookup check.
if (change.includes("FAIL_LOOKUP")) { console.log(script.includes("AB_NOTFOUND") ? "AB_ERROR change line 3: AB_NOTFOUND get_bd_pins /core_0/M_AXIS_0 | /core_0 | clk,resetn | SLOT_0_AXIS,SLOT_1_AXIS" : "AB_ERROR change line 3: ERROR: [BD 41-84] Exec TCL: required object is not specified"); process.exit(2); }
if (change.includes("FAIL_NOCELL")) { console.log(script.includes("AB_NOCELL") ? "AB_ERROR change line 2: AB_NOCELL get_bd_intf_pins /core_9/S | /core_9 | core_0,src_0" : "AB_ERROR change line 2: ERROR: [BD 41-84] Exec TCL: required object is not specified"); process.exit(2); }
if (change.includes("FAIL_BRACES")) { console.log("AB_ERROR change line 4: ERROR: [Common 17-161] Invalid option value '$" + "{all}' specified for 'objects'."); process.exit(2); }
// Like Vivado with the connect check: a stream pin given to connect_bd_net is named only by a script that has the check.
if (change.includes("FAIL_KIND")) { console.log(script.includes("AB_KIND") ? "AB_ERROR change line 2: AB_KIND connect_bd_net intf /src_0/M_AXIS" : "AB_ERROR change line 2: ERROR: [Common 17-161] Invalid option value '/src_0/M_AXIS' specified for 'objects'."); process.exit(2); }
if (change.includes("FAIL_PORT")) { console.log(script.includes("AB_NOTFOUND") ? "AB_ERROR change line 1: AB_NOTFOUND get_bd_pins /clk | / | sys_clk | " : "AB_ERROR change line 1: ERROR: [BD 41-84] Exec TCL: required object is not specified"); process.exit(2); }
if (change.includes("FAIL_OPTION")) { console.log("AB_ERROR change line 1: ERROR: [Common 17-170] Unknown option '-pin', please type 'connect_bd_net -help' for usage info."); // Like Vivado in a sourced script, -help returns its text: it shows only when the script prints it.
if (script.includes("puts $_ab_h")) console.log("AB_HELP_BEGIN\nconnect_bd_net\nDescription: \nConnect port and pin object list.\nSyntax: \nconnect_bd_net  [-net <arg>] [-quiet]\n                <objects>...\nReturns: \nTCL_OK\nExamples:\n  The following example connects two pins:\n    connect_bd_net [get_bd_pins /a/x] \\\n       [get_bd_pins /b/y] \n    \n  Note: more text\nERROR: not part of the help\nAB_HELP_END"); process.exit(2); }
// SE4: a bd_edit list reaches Vivado only as _ed_run's data, and only a script with the app's procedure runs it.
if (change.startsWith("_ed_run") && !(script.includes("proc _ed_run") && script.includes("interp alias $_ab_s _ed_run"))) { console.log('AB_ERROR change line 1: invalid command name "_ed_run"'); process.exit(2); }
// Fix 2: like the app's procedure, a * setting reports what it set and what it left for the card.
if (change.includes("{IN*_WIDTH}")) console.log("AB_EDIT_SET\t3\t/mon_0\tIN0_WIDTH,IN1_WIDTH\tIN2_WIDTH");
if (change.includes("{bad_ip}")) { console.log("AB_EDIT\tnoip\t1\tbad_ip"); console.log("AB_EDIT\tnomatch\t3\tmon_0/SLOT_9_AXIS\t/mon_0/SLOT_0_AXIS,/mon_0/SLOT_1_AXIS,/mon_0/clk"); console.log("AB_ERROR change line 1: AB_EDIT_FAILED 2"); process.exit(2); }
if (change.includes("{mon_0/clk}") && change.includes("{OPEN_CLOCK}")) { console.log("AB_EDIT_HINT\tclock\t/mon_0/clk\t/pll_0/clk_out1"); console.log("ERROR: [BD 41-758] The following clock pins are not connected"); console.log("AB_ERROR validate: validation failed"); process.exit(3); }
const added = [...change.matchAll(/create_bd_cell -type ip -vlnv (\S+) (\w+)/g), ...change.matchAll(/\{\d+ add \{(\w+)\} \{(\w+)\}\}/g)].map((m) => m[0].startsWith("{") ? [m[2], "vendor:ip:" + m[1] + ":1.0"] : [m[2], m[1]]);
if (change.includes("FAIL_VALIDATE")) { console.log("ERROR: [BD 41-758] The following clock pins are not connected"); console.log("/ila_0/clk"); console.log("INFO: [BD 1-1] later"); console.log("AB_ERROR validate: validation failed"); process.exit(3); }
const next = [...cells, ...added];
if (change.includes("WARN_CRIT")) console.log("AB_STEP_save\nCRITICAL WARNING: [BD 41-1938] from reading the design back");
if (change.includes("CRASH_PROJECT") && !script.includes("AB_STEP_reopen")) { fs.writeFileSync(bd, "half written\n"); console.log("ERROR: [Common 17-39] crashed"); process.exit(1); }
fs.writeFileSync(bd, next.map(([n, v]) => "cell " + n + " " + v).join("\n") + "\n");
fs.writeFileSync(writes[1], tcl(next));
if (change.includes("LEAVE_OPEN") && script.includes("_ab_unconnected")) console.log("AB_UNCONNECTED /mon_0/resetn,/mon_0/SLOT_1_AXIS");
console.log("AB_DONE");
process.exit(0);
`;

// The session's shared Vivado (vivado -mode tcl): reads "source" lines from stdin and keeps the open design in memory
// between them, as Vivado does: a failed change stays in memory, opening an open design returns it, and a System ILA
// opens a second, internal design, so closing "all open designs" as one argument does nothing (seen in Vivado 2025.2).
const SESSION_FAKE = String.raw`const fs = require("fs"), path = require("path"), readline = require("readline");
const log = (s) => fs.appendFileSync(path.join(__dirname, "calls.log"), s + "\n");
fs.writeFileSync(path.join(__dirname, "session.pid"), String(process.pid));
log("start");
let project = null, bd = null, mem = null;
const braces = (script, re) => [...script.matchAll(re)].map((m) => m[1]);
const tcl = (cells) => "proc create_root_design { parentCell } {\n" + cells.map(([n, v]) => "  set " + n + " [ create_bd_cell -type ip -vlnv " + v + " " + n + " ]\n").join("") + "}\ncreate_root_design \"\"\n";
const read = () => fs.readFileSync(bd, "utf8").split("\n").filter(Boolean).map((l) => l.split(" ").slice(1));
const child = () => mem && mem.some(([, v]) => v.includes("system_ila"));
function run(script) {
  if (/^close_project/m.test(script)) { log("close"); project = bd = mem = null; return; }
  if (/^close_bd_design -quiet \[get_bd_designs -quiet\]/m.test(script)) { log("restore"); if (!child()) bd = mem = null; return; }
  if (/^close_bd_design \[get_bd_designs \w+\]/m.test(script)) {
    log("restore");
    if (!mem.sticky) bd = mem = null;
    if (bd) throw new Error("still open: " + path.basename(bd, ".bd"));
    return;
  }
  if (!script.includes("AB_STEP_open")) {
    const op = /^open_project \{([^}]+)\}/m.exec(script);
    if (op) { project = op[1]; log("open"); fs.appendFileSync(path.join(__dirname, "opened.log"), project + "\n"); }
    const ob = /^open_bd_design \{([^}]+)\}/m.exec(script);
    if (ob) { if (!project) throw new Error("no project is open"); if (!(mem && bd === ob[1])) { bd = ob[1]; mem = read(); } return; }
  }
  if (!bd) throw new Error("no block design is open");
  if (script.includes("Block design:")) {
    const dir = /^cd \{([^}]+)\}/m.exec(script)[1];
    fs.mkdirSync(path.join(dir, "reports"), { recursive: true });
    fs.writeFileSync(path.join(dir, "reports/bd_info.txt"), "Block design: " + path.basename(bd, ".bd") + "\n== Cells\n" + mem.map(([n, v]) => "/" + n + "  " + v).join("\n") + "\n");
    log("info");
    return;
  }
  log("trial");
  const writes = braces(script, /write_bd_tcl -force \{([^}]+)\}/g);
  const change = fs.readFileSync(braces(script, /open \{([^}]+)\} r/g)[0], "utf8");
  fs.writeFileSync(writes[0], tcl(mem));
  if (change.includes("DIE_SESSION")) process.exit(1);
  const edits = [...change.matchAll(/\{\d+ add \{(\w+)\} \{(\w+)\}\}/g)].map((m) => ["", "vendor:ip:" + m[1] + ":1.0", m[2]]);
  for (const m of [...change.matchAll(/create_bd_cell -type ip -vlnv (\S+) (\w+)/g), ...edits]) {
    if (mem.some(([n]) => n === m[2])) { console.log("AB_ERROR change line 1: ERROR: [BD 41-79] Exec TCL: Specified object '/" + m[2] + "' already exists."); return; }
    mem.push([m[2], m[1]]);
  }
  if (change.includes("STICKY_DESIGN")) mem.sticky = true;
  if (change.includes("FAIL_CHANGE")) { console.log('AB_ERROR change line 2: invalid command name "bogus"'); return; }
  fs.writeFileSync(bd, mem.map(([n, v]) => "cell " + n + " " + v).join("\n") + "\n");
  mem = read();
  fs.writeFileSync(writes[1], tcl(mem));
  if (change.includes("LEAVE_OPEN") && script.includes("_ab_unconnected")) console.log("AB_UNCONNECTED /mon_0/resetn,/mon_0/SLOT_1_AXIS");
  console.log("AB_DONE");
}
console.log("****** Vivado v2025.2 (fake)");
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const token = /AB_END (\w+)/.exec(line);
  if (!token) return;
  const source = /source -notrace \{([^}]+)\}/.exec(line);
  if (!source) { console.log("Vivado% AB_END " + token[1] + " 0"); return; }
  let rc = 0, msg = "";
  try { run(fs.readFileSync(source[1], "utf8")); } catch (e) { rc = 1; msg = e.message; }
  process.stdout.write("\nAB_END " + token[1] + " " + rc + " " + msg + "\n");
});
`;

let root: string;
let fakeDir: string;
const saved = process.env.AGENT_BENCH_VIVADO;
beforeEach(async () => {
	root = await mkdtemp(path.join(os.tmpdir(), "il4 ws "));
	fakeDir = await mkdtemp(path.join(os.tmpdir(), "il4-fake-"));
	await writeFile(path.join(fakeDir, "fake.cjs"), FAKE);
	await writeFile(path.join(fakeDir, "session.cjs"), SESSION_FAKE);
	const launcher = path.join(fakeDir, process.platform === "win32" ? "vivado.cmd" : "vivado");
	await writeFile(launcher, process.platform === "win32" ? `@echo off\r\nnode "%~dp0fake.cjs" %*\r\n` : `#!/bin/sh\nexec node "$(dirname "$0")/fake.cjs" "$@"\n`, { mode: 0o755 });
	process.env.AGENT_BENCH_VIVADO = launcher;
});
afterEach(async () => {
	if (saved === undefined) delete process.env.AGENT_BENCH_VIVADO; else process.env.AGENT_BENCH_VIVADO = saved;
	await rm(root, { recursive: true, force: true });
	await rm(fakeDir, { recursive: true, force: true });
	await rm(`${root}-runs`, { recursive: true, force: true });
});

/** A Vivado project at <dir>/<stem>.xpr whose design set lists the given block designs and ../rtl/gen.v. */
async function project(dir: string, stem: string, designs: string[]) {
	const xprDir = path.join(root, dir);
	await mkdir(xprDir, { recursive: true });
	await mkdir(path.join(root, "rtl"), { recursive: true });
	await writeFile(path.join(root, "rtl", "gen.v"), "module gen(input clk); endmodule\n");
	for (const bd of designs) {
		const file = path.join(xprDir, `${stem}.srcs`, "sources_1", "bd", bd, `${path.basename(bd)}.bd`);
		await mkdir(path.dirname(file), { recursive: true });
		await writeFile(file, "cell src_0 vendor:ip:source:1.0\ncell sink_0 vendor:ip:sink:1.0\n");
	}
	const files = [...designs.map((bd) => `$PSRCDIR/sources_1/bd/${bd}/${path.basename(bd)}.bd`), "$PPRDIR/../rtl/gen.v"];
	await writeFile(path.join(xprDir, `${stem}.xpr`), `<?xml version="1.0" encoding="UTF-8"?>
<Project Product="Vivado" Version="7" Minor="71" Path="${path.join(xprDir, `${stem}.xpr`).replace(/\\/g, "/")}">
  <Configuration><Option Name="Part" Val="xc7a35tcpg236-1"/></Configuration>
  <FileSets Version="1" Minor="32">
    <FileSet Name="sources_1" Type="DesignSrcs" RelSrcDir="$PSRCDIR/sources_1">
${files.map((f) => `      <File Path="${f}"><FileInfo><Attr Name="UsedIn" Val="synthesis"/></FileInfo></File>`).join("\n")}
      <Config><Option Name="TopModule" Val="gen"/></Config>
    </FileSet>
  </FileSets>
</Project>
`);
	return { xpr: `${dir}/${stem}.xpr`, bd: (name: string) => path.join(xprDir, `${stem}.srcs`, "sources_1", "bd", name, `${path.basename(name)}.bd`) };
}

const calls = async () => (await readFile(path.join(fakeDir, "calls.log"), "utf8").catch(() => "")).split("\n").filter(Boolean);
const ctx = (extra: Partial<ToolContext> = {}): ToolContext => ({ workspace: root, exec: realExec, commands: { compile: [], simulate: [] }, ...extra });
const ADD = "set c [create_bd_cell -type ip -vlnv vendor:ip:monitor:1.0 mon_0]\nset_property -dict [list CONFIG.SLOTS {2}] $c";

describe("IL4 target selection", () => {
	it("one project with a block design: bd_info reads it read-only and saves the report under .agentbench", async () => {
		const p = await project("hw prj", "demo", ["sys"]);
		const out = await bdInfo.run({}, ctx());
		expect(out.ok, out.text).toBe(true);
		expect(out.text).toContain(`Block design hw prj/demo.srcs/sources_1/bd/sys/sys.bd of ${p.xpr} (read from a copy; the project was not opened):`);
		expect(out.text).toContain("/src_0  vendor:ip:source:1.0");
		// SE3: the stream groups, before the per-net list, also in the saved report.
		expect(out.text).toContain("== Stream groups (streams between the same two blocks; a * path matches exactly the streams of its group)\n- 1 stream: /src_0/M_AXIS -> /core_0/SLOT_0_AXIS; clock /clk_in (net clk_net); reset /rst_in (net rst_net)\n== AXI4-Stream nets");
		expect(await readFile(path.join(root, ".agentbench/bd/hw_prj_demo-sys/reports/bd_info.txt"), "utf8")).toContain("- 1 stream: /src_0/M_AXIS -> /core_0/SLOT_0_AXIS");
		expect(out.text).toMatch(/Saved: \.agentbench\/bd\/hw_prj_demo-sys\/reports\/bd_info\.txt/);
		const script = await readFile(path.join(root, ".agentbench/bd/hw_prj_demo-sys/bd_info.tcl"), "utf8");
		expect(script).toMatch(/^open_project -read_only \{.*agentbench-bd-[^/]*\/hw prj\/demo\.xpr\}$/m);
		expect(await calls()).toEqual(["info"]);
	});
	it("several projects: nothing runs and every project is listed, in English and Japanese; a valid choice runs", async () => {
		await project("a", "one", ["sys"]);
		await project("b", "two", []);
		const out = await bdInfo.run({}, ctx());
		expect(out.ok).toBe(false);
		expect(out.text).toBe("The open folder contains 2 Vivado projects:\n- a/one.xpr (block design: a/one.srcs/sources_1/bd/sys/sys.bd)\n- b/two.xpr (no block design)\nNothing was run. Ask the user which one to use, then call bd_info again with project set to the chosen path.");
		const ja = await bdApply.run({ content: ADD }, ctx({ ja: true }));
		expect(ja.text).toContain("開いているフォルダーには Vivado プロジェクトが 2 個あります:");
		expect(ja.text).toContain("project にそのパスを指定して bd_apply をもう一度呼んでください。");
		expect(await calls()).toEqual([]);
		expect((await bdInfo.run({ project: "b/two.xpr" }, ctx())).text).toBe("b/two.xpr has no block design.");
		expect((await bdInfo.run({ project: "a/one.xpr" }, ctx())).ok).toBe(true);
	});
	it("no project, and two block designs with the same name", async () => {
		expect((await bdInfo.run({}, ctx())).text).toBe("The open folder has no Vivado project with a block design.");
		const p = await project("prj", "demo", ["left/sys", "right/sys"]);
		const out = await bdInfo.run({ design: "sys" }, ctx());
		expect(out.text).toContain("sys does not name exactly one block design of prj/demo.xpr.");
		expect(out.text).toContain("- prj/demo.srcs/sources_1/bd/left/sys/sys.bd");
		expect((await bdInfo.run({ design: "prj/demo.srcs/sources_1/bd/right/sys/sys.bd" }, ctx())).ok).toBe(true);
		expect((await blockDesignProjects(root))[0]!.designs).toHaveLength(2);
		void p;
	});
	it("offers the tools only when a block design exists", async () => {
		const base: ToolSpec[] = [];
		expect((await withBlockDesignTools(base, root)).map((s) => s.name)).toEqual([]);
		await project("prj", "demo", []);
		expect((await withBlockDesignTools(base, root)).map((s) => s.name)).toEqual([]);
		await project("prj2", "demo", ["sys"]);
		expect((await withBlockDesignTools(base, root)).map((s) => s.name)).toEqual(["bd_info", "bd_edit", "bd_apply"]);
	});
	it("no Vivado", async () => {
		await project("prj", "demo", ["sys"]);
		process.env.AGENT_BENCH_VIVADO = "";
		const savedPath = process.env.PATH;
		process.env.PATH = "";
		try {
			expect((await bdInfo.run({}, ctx())).text).toBe("Vivado not found; put vivado on PATH or set AGENT_BENCH_VIVADO");
			expect((await bdApply.run({ content: ADD }, ctx({ approveBlockDesign: async () => true }))).text).toBe("Vivado not found; put vivado on PATH or set AGENT_BENCH_VIVADO");
		} finally { process.env.PATH = savedPath; }
	});
});

describe("IL4 bd_apply", () => {
	const asked: { tcl: string; difference: string }[] = [];
	const approve = (answer: boolean | (() => Promise<boolean>)) => async (r: { tcl: string; difference: string }) => { asked.push(r); return typeof answer === "function" ? answer() : answer; };
	beforeEach(() => { asked.length = 0; });

	it.each([false, true])("pins left unconnected go back to the model once, before the user is asked (ja %s)", async (ja) => {
		await project("prj", "demo", ["sys"]);
		const open = `${ADD}\n# LEAVE_OPEN`;
		const first = await bdApply.run({ content: open }, ctx({ approveBlockDesign: approve(true), ...(ja ? { ja } : {}) }));
		expect(asked).toHaveLength(0);
		expect(first.ok).toBe(false);
		expect(first.text).toContain(ja
			? "コピーで実行され検証も通りましたが、まだ何も適用しておらず、ユーザーにも聞いていません。新しいブロックのピンがまだ未接続です: /mon_0/resetn, /mon_0/SLOT_1_AXIS。"
			: "The Tcl ran on a copy and validated, but nothing was applied and the user has not been asked yet: pins of the new blocks are still unconnected: /mon_0/resetn, /mon_0/SLOT_1_AXIS.");
		// The same Tcl again means these pins stay unconnected: now the user is asked, and sees the list.
		const second = await bdApply.run({ content: open }, ctx({ approveBlockDesign: approve(true), ...(ja ? { ja } : {}) }));
		const line = ja ? "新しいブロックで未接続のピン: /mon_0/resetn, /mon_0/SLOT_1_AXIS" : "Left unconnected on new blocks: /mon_0/resetn, /mon_0/SLOT_1_AXIS";
		expect(asked).toHaveLength(1);
		expect(asked[0]!.difference.endsWith(`- mon_0\n${line}`)).toBe(true);
		expect(second.ok, second.text).toBe(true);
		expect(second.text).toContain(line);
	});
	it("a changed Tcl that still leaves pins open goes back again; a change with nothing open is asked at once", async () => {
		await project("prj", "demo", ["sys"]);
		await bdApply.run({ content: `${ADD}\n# LEAVE_OPEN` }, ctx({ approveBlockDesign: approve(false) }));
		const changed = await bdApply.run({ content: `${ADD}\n# LEAVE_OPEN changed` }, ctx({ approveBlockDesign: approve(false) }));
		expect(changed.text).toContain("nothing was applied and the user has not been asked yet");
		expect(asked).toHaveLength(0);
		await bdApply.run({ content: ADD }, ctx({ approveBlockDesign: approve(false) }));
		expect(asked).toHaveLength(1);
	});
	it("explains text in braces whatever Vivado's wording, and only when it echoes an unreplaced name", () => {
		const hint = "Vivado received the text \"${a}\" itself";
		expect(tclHints("ERROR: [BD 5-110] Interface Pin or Interface Port ${a} not found.", "", false)).toContain(hint);
		expect(tclHints("Invalid option value '${a}' specified for 'objects'.", "", false)).toContain(hint);
		expect(tclHints("Invalid option value '$streams' specified for 'objects'.", "", true)).toContain("「$streams」");
		expect(tclHints("Invalid option value '/asg/m00_axis' specified for 'objects'.", "", false)).toBe("");
		expect(tclHints("cost is 5 $ per unit", "", false)).toBe("");
	});
	it("a failed call keeps nothing: said only when this call did not create the missing block", () => {
		const text = "AB_NOCELL get_bd_pins /mon/clk | /mon | a,b";
		expect(tclHints(text, "connect_bd_net [get_bd_pins /a/clk] [get_bd_pins /mon/clk]", false)).toContain("starts from the saved design");
		expect(tclHints(text, "set m [create_bd_cell -type ip -vlnv v:l:n:1 mon]\nconnect_bd_net", false)).toBe("");
	});
	it("tries the change on a copy, asks with the Tcl and the difference, then applies it with a backup", async () => {
		const p = await project("hw prj", "demo", ["sys"]);
		const out = await bdApply.run({ content: ADD }, ctx({ approveBlockDesign: approve(true) }));
		expect(out.ok, out.text).toBe(true);
		expect(asked).toHaveLength(1);
		expect(asked[0]!.tcl).toBe(ADD);
		expect(asked[0]!.difference).toBe("Blocks: 2 → 3\nBlock design changed compared to baseline:\nAdded cells:\n- mon_0");
		expect(out.text).toMatch(/^Applied to hw prj\/demo\.srcs\/sources_1\/bd\/sys\/sys\.bd after the user approved; validated and saved\. Backup: \.agentbench\/bd_backups\/hw_prj_demo-sys-/);
		expect(out.text).toContain("The difference, read back from Vivado:\nBlocks: 2 → 3");
		expect(await readFile(p.bd("sys"), "utf8")).toContain("cell mon_0 vendor:ip:monitor:1.0");
		expect(await calls()).toEqual(["copy", "project"]);
		expect(out.text).not.toContain("unconnected");
		// The backup is not a second project: the next call still finds exactly one.
		expect((await bdInfo.run({}, ctx())).ok).toBe(true);
		const backups = await readdir(path.join(root, ".agentbench/bd_backups"));
		expect(await readFile(path.join(root, ".agentbench/bd_backups", backups[0]!, "design", "sys.bd"), "utf8")).not.toContain("mon_0");
		// The copy is gone.
		expect((await readdir(os.tmpdir())).filter((n) => n.startsWith("agentbench-bd-") && existsSync(path.join(os.tmpdir(), n, "hw prj")))).toEqual([]);
	});
	it("the user says no: nothing is applied", async () => {
		const p = await project("prj", "demo", ["sys"]);
		const before = await readFile(p.bd("sys"), "utf8");
		const out = await bdApply.run({ content: ADD }, ctx({ approveBlockDesign: approve(false) }));
		expect(out.ok).toBe(false);
		expect(out.text).toBe("The user declined. Nothing was applied to prj/demo.srcs/sources_1/bd/sys/sys.bd. Do not repeat the change; ask what they want instead.");
		expect(await readFile(p.bd("sys"), "utf8")).toBe(before);
		expect(await calls()).toEqual(["copy"]);
	});
	it("without a way to ask, nothing is applied", async () => {
		await project("prj", "demo", ["sys"]);
		const out = await bdApply.run({ content: ADD }, ctx());
		expect(out.text).toMatch(/^bd_apply needs the user's approval, which this run cannot ask for\. Nothing was applied\./);
		expect(await calls()).toEqual(["copy"]);
	});
	it("a crash halfway through the project run restores the backup", async () => {
		const p = await project("prj", "demo", ["sys"]);
		const before = await readFile(p.bd("sys"), "utf8");
		const out = await bdApply.run({ content: `${ADD}\n# CRASH_PROJECT` }, ctx({ approveBlockDesign: approve(true) }));
		expect(out.ok).toBe(false);
		expect(out.text).toMatch(/^Applying to the project failed \(stopped before the end \(exit code 1\)\nERROR: \[Common 17-39\] crashed\)\. prj\/demo\.srcs\/sources_1\/bd\/sys\/sys\.bd was restored from the backup \.agentbench\/bd_backups\//);
		expect(await readFile(p.bd("sys"), "utf8")).toBe(before);
	});
	it("a failing change or validation on the copy never reaches the project or the user", async () => {
		const p = await project("prj", "demo", ["sys"]);
		const before = await readFile(p.bd("sys"), "utf8");
		const change = await bdApply.run({ content: `${ADD}\n# FAIL_CHANGE` }, ctx({ approveBlockDesign: approve(true) }));
		expect(change.text).toMatch(/^The Tcl failed on a copy: line 2: invalid command name "bogus"\n"bogus" is not available in bd_apply\. Available: create_bd_cell, set_property, connect_bd_net, connect_bd_intf_net, delete_bd_objs, get_bd_cells, get_bd_pins, get_bd_intf_pins, get_bd_nets, get_bd_intf_nets, get_bd_ports, get_bd_intf_ports, get_bd_addr_segs, get_bd_addr_spaces, puts and plain Tcl control flow\.\nThe project was not touched\. Log: \.agentbench\/bd\/prj_demo-sys\/[^/]+\/copy\/apply\.log$/);
		const changeJa = await bdApply.run({ content: `${ADD}\n# FAIL_CHANGE` }, ctx({ approveBlockDesign: approve(true), ja: true }));
		expect(changeJa.text).toContain('\n「bogus」は bd_apply では使えません。使えるもの: create_bd_cell, set_property,');
		const validate = await bdApply.run({ content: `${ADD}\n# FAIL_VALIDATE` }, ctx({ approveBlockDesign: approve(true), ja: true }));
		expect(validate.text).toMatch(/^コピーで validate_bd_design が失敗しました: validation failed\nERROR: \[BD 41-758\] The following clock pins are not connected \/ila_0\/clk\nプロジェクトには触れていません。 ログ: \.agentbench\/bd\/prj_demo-sys\/[^/]+\/copy\/apply\.log$/);
		// An option error carries the command's own Syntax and first example from Vivado's help, nothing else of it.
		const option = await bdApply.run({ content: `${ADD}\n# FAIL_OPTION` }, ctx({ approveBlockDesign: approve(true) }));
		expect(option.text).toMatch(/^The Tcl failed on a copy: line 1: ERROR: \[Common 17-170\] Unknown option '-pin', please type 'connect_bd_net -help' for usage info\.\nVivado's help for connect_bd_net: connect_bd_net \[-net <arg>\] \[-quiet\] <objects>\.\.\.\nExample from Vivado's help: connect_bd_net \[get_bd_pins \/a\/x\] \[get_bd_pins \/b\/y\]\nThe project was not touched\./);
		expect(option.text).not.toContain("not part of the help");
		const optionJa = await bdApply.run({ content: `${ADD}\n# FAIL_OPTION` }, ctx({ approveBlockDesign: approve(true), ja: true }));
		expect(optionJa.text).toContain("\nVivado のヘルプによる connect_bd_net の書き方: connect_bd_net [-net <arg>] [-quiet] <objects>...\nVivado のヘルプの例: connect_bd_net [get_bd_pins /a/x] [get_bd_pins /b/y]\n");
		// A lookup of one plain name that finds nothing names the block's real pins, or the blocks there.
		const lookup = await bdApply.run({ content: `${ADD}\n# FAIL_LOOKUP` }, ctx({ approveBlockDesign: approve(true) }));
		expect(lookup.text).toMatch(/^The Tcl failed on a copy: line 3: get_bd_pins found nothing for \/core_0\/M_AXIS_0\. \/core_0 has pins \(get_bd_pins, connect_bd_net\): clk, resetn; interface pins \(get_bd_intf_pins, connect_bd_intf_net\): SLOT_0_AXIS, SLOT_1_AXIS\. Use one of these names \(add -quiet only to test whether one exists\)\.\nThe project was not touched\./);
		const lookupJa = await bdApply.run({ content: `${ADD}\n# FAIL_LOOKUP` }, ctx({ approveBlockDesign: approve(true), ja: true }));
		expect(lookupJa.text).toContain("line 3: get_bd_pins で /core_0/M_AXIS_0 が見つかりませんでした。/core_0 のピン (get_bd_pins, connect_bd_net): clk, resetn。インターフェースピン (get_bd_intf_pins, connect_bd_intf_net): SLOT_0_AXIS, SLOT_1_AXIS。この中の名前を使ってください");
		const nocell = await bdApply.run({ content: `${ADD}\n# FAIL_NOCELL` }, ctx({ approveBlockDesign: approve(true) }));
		expect(nocell.text).toContain("line 2: get_bd_intf_pins found nothing for /core_9/S: there is no block /core_9. Blocks at that level: core_0, src_0.\n");
		const nocellJa = await bdApply.run({ content: `${ADD}\n# FAIL_NOCELL` }, ctx({ approveBlockDesign: approve(true), ja: true }));
		expect(nocellJa.text).toContain("get_bd_intf_pins で /core_9/S が見つかりませんでした。ブロック /core_9 がありません。同じ階層のブロック: core_0, src_0。");
		// The block was not made in this call: the reply says every call starts from the saved design.
		expect(nocell.text).toContain("\nEach bd_apply call starts from the saved design, and a call that failed changed nothing, so /core_9 from an earlier call does not exist.");
		expect(nocellJa.text).toContain("\nbd_apply は毎回保存済みのデザインから始まり、失敗した呼び出しは何も変えません。そのため前の呼び出しで作ろうとした /core_9 はありません。");
		const braces = await bdApply.run({ content: `${ADD}\n# FAIL_BRACES` }, ctx({ approveBlockDesign: approve(true) }));
		expect(braces.text).toContain("\nVivado received the text \"${all}\" itself, not the variable's value: inside curly braces { } Tcl does not replace $name. Build lists with [list $a $b] or [concat $a $b]; use { } only for fixed text.\n");
		const bracesJa = await bdApply.run({ content: `${ADD}\n# FAIL_BRACES` }, ctx({ approveBlockDesign: approve(true), ja: true }));
		expect(bracesJa.text).toContain("\nVivado は変数の値ではなく「${all}」という文字そのものを受け取りました。");
		const kind = await bdApply.run({ content: `${ADD}\n# FAIL_KIND` }, ctx({ approveBlockDesign: approve(true) }));
		expect(kind.text).toContain("line 2: /src_0/M_AXIS is an interface pin (a whole AXI or AXI-Stream bus), so connect_bd_net cannot connect it. Use connect_bd_intf_net: connect_bd_intf_net [get_bd_intf_pins /src_0/M_AXIS] [get_bd_intf_pins <other pin>]\n");
		const kindJa = await bdApply.run({ content: `${ADD}\n# FAIL_KIND` }, ctx({ approveBlockDesign: approve(true), ja: true }));
		expect(kindJa.text).toContain("/src_0/M_AXIS はインターフェースピン (AXI や AXI-Stream のバス全体) なので connect_bd_net では接続できません。connect_bd_intf_net を使ってください");
		expect(kind.text).not.toContain("starts from the saved design");
		const port = await bdApply.run({ content: `${ADD}\n# FAIL_PORT` }, ctx({ approveBlockDesign: approve(true) }));
		expect(port.text).toContain("get_bd_pins found nothing for /clk. The design's ports (get_bd_ports, connect_bd_net): sys_clk; interface ports (get_bd_intf_ports, connect_bd_intf_net): none.");
		const nothing = await bdApply.run({ content: "set x [get_bd_cells src_0]" }, ctx({ approveBlockDesign: approve(true) }));
		expect(nothing.text).toBe("The Tcl ran on a copy and validated, but the block design did not change. Nothing was applied.");
		expect(asked).toHaveLength(0);
		expect(await readFile(p.bd("sys"), "utf8")).toBe(before);
	});
	it("the original changed after the copy: nothing is applied", async () => {
		const p = await project("prj", "demo", ["sys"]);
		const out = await bdApply.run({ content: ADD }, ctx({ approveBlockDesign: approve(async () => { await writeFile(p.bd("sys"), "cell edited_0 vendor:ip:x:1.0\n"); return true; }) }));
		expect(out.text).toBe("prj/demo.srcs/sources_1/bd/sys/sys.bd changed after the copy was made, so nothing was applied. Call bd_apply again.");
		expect(await readFile(p.bd("sys"), "utf8")).toBe("cell edited_0 vendor:ip:x:1.0\n");
		expect(await calls()).toEqual(["copy"]);
	});
	it("refuses forbidden commands before Vivado starts, in English and Japanese", async () => {
		await project("prj", "demo", ["sys"]);
		for (const bad of ["exec rm -rf /", "set f [open x.txt w]", "file delete x", "source other.tcl", "cd ..", "socket h 1", "load x.dll", "eval $s", "if {1} { exec calc }", "::exec x"]) {
			const out = await bdApply.run({ content: bad }, ctx({ approveBlockDesign: approve(true) }));
			expect(out.ok, bad).toBe(false);
			expect(out.text, bad).toMatch(/^bd_apply refuses \w+\. Only create_bd_cell, set_property, connect_bd_net, connect_bd_intf_net, get_bd_\*, delete_bd_objs and plain control flow are allowed\. Nothing was run\.$/);
		}
		expect((await bdApply.run({ content: "exec x" }, ctx({ ja: true }))).text).toBe("bd_apply では使えないコマンドがあります: exec。使えるのは create_bd_cell, set_property, connect_bd_net, connect_bd_intf_net, get_bd_*, delete_bd_objs と通常の制御構文だけです。何も実行していません。");
		expect(refusedBdCommands(ADD)).toEqual([]);
		expect(refusedBdCommands('set_property CONFIG.NAME {file} $c')).toEqual([]);
		expect(await calls()).toEqual([]);
	});
});

describe("SE4 bd_edit", () => {
	const LIST = "add monitor mon_0\nset mon_0 SLOTS 2\nconnect mon_0/SLOT_*_AXIS /src_0/M_AXIS";
	it.each([false, true])("the same card as bd_apply, with the list and the tool; saved with its name (ja=%s)", async (ja) => {
		const p = await project("prj", "demo", ["sys"]);
		const asked: { tcl: string; difference: string; list?: string; tool?: string }[] = [];
		const out = await bdEdit.run({ content: LIST }, ctx({ approveBlockDesign: async (r) => { asked.push(r); return true; }, ...(ja ? { ja: true } : {}) }));
		expect(out.ok, out.text).toBe(true);
		expect(asked).toHaveLength(1);
		expect(asked[0]!.list).toBe(LIST);
		expect(asked[0]!.tool).toBe("bd_edit");
		expect(asked[0]!.tcl).toBe("_ed_run {{1 add {monitor} {mon_0}} {2 set {mon_0} {SLOTS} {2}} {3 connect {mon_0/SLOT_*_AXIS} {/src_0/M_AXIS}}}");
		expect(asked[0]!.difference).toContain(ja ? "追加されたブロック:\n- mon_0" : "Added cells:\n- mon_0");
		expect(await readFile(p.bd("sys"), "utf8")).toContain("cell mon_0 vendor:ip:monitor:1.0");
		expect(await calls()).toEqual(["copy", "project"]);
		expect(out.bdSaved).toMatchObject({ tool: "bd_edit" });
		expect(out.bdSaved!.text.split("\n")[0]).toBe(ja ? "bd_edit で prj/demo.srcs/sources_1/bd/sys/sys.bd に保存しました (Vivado から読み戻した内容):" : "Saved in prj/demo.srcs/sources_1/bd/sys/sys.bd with bd_edit, as read back from Vivado:");
	});
	it("bd_apply's own Tcl cannot call the list procedure", async () => {
		await project("prj", "demo", ["sys"]);
		const out = await bdApply.run({ content: "_ed_run {{1 add {monitor} {mon_0}}}" }, ctx({ approveBlockDesign: async () => true }));
		expect(out.ok).toBe(false);
		expect(out.text).toContain('invalid command name "_ed_run"');
	});
	it("a wrong line is refused before Vivado; the user is never asked", async () => {
		await project("prj", "demo", ["sys"]);
		let asked = 0;
		const out = await bdEdit.run({ content: "add monitor\nlink a b" }, ctx({ approveBlockDesign: async () => { asked++; return true; } }));
		expect(out.text.split("\n")).toEqual(["bd_edit found problems in the list; nothing was run:", "- line 1: add needs an IP name and a new block name: add <IP name> <new block>", "- line 2: \"link\" is not a kind of line. Use add, set, connect, disconnect, address or port."]);
		expect(await calls()).toEqual([]);
		expect(asked).toBe(0);
	});
	it.each([false, true])("every problem Vivado found comes back together, with the closest names (ja=%s)", async (ja) => {
		await project("prj", "demo", ["sys"]);
		let asked = 0;
		const out = await bdEdit.run({ content: "add bad_ip mon_0\nset mon_0 SLOTS 2\nconnect mon_0/SLOT_9_AXIS /src_0/M_AXIS" }, ctx({ approveBlockDesign: async () => { asked++; return true; }, ...(ja ? { ja: true } : {}) }));
		expect(out.ok).toBe(false);
		expect(out.text.split("\n").slice(0, 3)).toEqual(ja
			? ["bd_edit のリストに問題があります。何も変更していません (すべての行を確認しました):", "- 1 行目: カタログに bad_ip という IP はありません (ip_search で名前を探せます)。", "- 3 行目: mon_0/SLOT_9_AXIS に一致するものがありません。近い名前: /mon_0/SLOT_0_AXIS、/mon_0/SLOT_1_AXIS、/mon_0/clk"]
			: ["bd_edit found problems in the list; nothing was changed (every line was checked):", "- line 1: no IP named bad_ip in the catalog (ip_search finds the name).", "- line 3: mon_0/SLOT_9_AXIS matches nothing. Closest: /mon_0/SLOT_0_AXIS, /mon_0/SLOT_1_AXIS, /mon_0/clk"]);
		expect(out.text).toContain(ja ? "プロジェクトには触れていません。" : "The project was not touched.");
		// A failed list keeps nothing: a block it added is not there next time (a live run sent only the connects).
		expect(out.text).toContain(ja ? "このリストからは何も残っていません。直したリスト全体 (add の行も) をもう一度送ってください。" : "Nothing from this list was kept: send the whole list again, add lines included, with the fix.");
		expect(out.bdTrial).toEqual({ failed: true, kind: "bd_edit: noip, nomatch", last: ja ? "- 1 行目: カタログに bad_ip という IP はありません (ip_search で名前を探せます)。" : "- line 1: no IP named bad_ip in the catalog (ip_search finds the name)." });
		expect(asked).toBe(0);
		expect(await calls()).toEqual(["copy"]);
	});
	it.each([false, true])("a set line with a * shows on the card which settings it changed (ja=%s)", async (ja) => {
		await project("prj", "demo", ["sys"]);
		const asked: { difference: string }[] = [];
		const out = await bdEdit.run({ content: "add monitor mon_0\nset mon_0 NUM_PORTS 2\nset mon_0 IN*_WIDTH 4" }, ctx({ approveBlockDesign: async (r) => { asked.push(r); return true; }, ...(ja ? { ja: true } : {}) }));
		expect(out.ok, out.text).toBe(true);
		const note = ja ? "3 行目 (set mon_0 IN*_WIDTH 4) で変更した設定: IN0_WIDTH、IN1_WIDTH。/mon_0 にその番号のピンがないため変えていない設定: IN2_WIDTH。" : "Line 3 (set mon_0 IN*_WIDTH 4) changed: IN0_WIDTH, IN1_WIDTH. Left as they are, because no pin of /mon_0 has their number: IN2_WIDTH.";
		expect(asked[0]!.difference).toContain(note);
		expect(out.text).toContain(note);
	});
	it("an open clock fails validation and the list gets the clock its streams use, not connected", async () => {
		await project("prj", "demo", ["sys"]);
		const out = await bdEdit.run({ content: "add monitor mon_0\nconnect mon_0/clk OPEN_CLOCK" }, ctx({ approveBlockDesign: async () => true }));
		expect(out.ok).toBe(false);
		expect(out.text).toContain("validate_bd_design failed on a copy");
		expect(out.text).toContain("Open clock and reset pins:\n- /mon_0/clk: the streams connected to this block use /pll_0/clk_out1 (connect mon_0/clk /pll_0/clk_out1).");
		expect(out.text).toContain("Nothing from this list was kept: send the whole list again, add lines included, with the fix.");
	});
});

describe("SE4b a missing address is never finished", () => {
	it("counts only segments of new blocks or of their address spaces", () => {
		const w = (seg: string, space: string) => `CRITICAL WARNING: [BD 41-1356] Address block <${seg}> is not mapped into <${space}>. Please use Address Editor to either map or exclude it.`;
		expect(missingAddresses([w("/dma_9/S_AXI_LITE/Reg", "/cpu/Data"), w("/ram/S_AXI/Mem0", "/dma_9/Data_MM2S"), w("/old/S_AXI/Reg", "/cpu/Data"), "CRITICAL WARNING: [BD 41-2559] other"], ["dma_9"]))
			.toEqual(["/dma_9/S_AXI_LITE/Reg → /cpu/Data", "/ram/S_AXI/Mem0 → /dma_9/Data_MM2S"]);
		expect(missingAddresses([w("/dma_90/S/Reg", "/cpu/Data")], ["dma_9"])).toEqual([]);
		// The wording Vivado 2025.2 really prints (seen on a MicroBlaze design with a DMA and no address auto).
		const real = (seg: string, space: string) => `CRITICAL WARNING: [BD 41-1356] Slave segment <${seg}> is not assigned into address space <${space}>. Please use Address Editor to either assign or exclude it.`;
		expect(missingAddresses([real("/dma_9/S_AXI_LITE/Reg", "/cpu/Data"), real("/old/S_AXI/Reg", "/cpu/Data")], ["dma_9"])).toEqual(["/dma_9/S_AXI_LITE/Reg → /cpu/Data"]);
	});
	it.each(["bd_apply", "bd_edit"] as const)("%s sends it back once, then the card, the result and the answer say it is not finished", async (tool) => {
		await project("prj", "demo", ["sys"]);
		const asked: { difference: string }[] = [];
		const content = tool === "bd_apply" ? `${ADD}\n# NO_ADDRESS` : "add NO_ADDRESS mon_0";
		const spec = tool === "bd_apply" ? bdApply : bdEdit;
		const run = (ja = false) => spec.run({ content }, ctx({ approveBlockDesign: async (r) => { asked.push(r); return true; }, ...(ja ? { ja } : {}) }));
		const first = await run();
		expect(first.ok).toBe(false);
		expect(first.text).toBe(`The change ran on a copy and validated, but nothing was applied and the user has not been asked yet: address segments of the new blocks have no address: /mon_0/S_AXI/Reg → /cpu_0/Data. A block without an address cannot be reached, so the design is not finished even though Vivado validated it. Give them addresses (in bd_edit, the line \`address auto\` gives addresses only to segments that have none), or say in your answer why they stay without. Calling ${tool} again with the same change asks the user and says the addresses are missing.`);
		expect(asked).toHaveLength(0);
		const second = await run();
		expect(second.ok, second.text).toBe(true);
		expect(asked[0]!.difference).toContain("Not finished: no address for /mon_0/S_AXI/Reg → /cpu_0/Data");
		expect(asked[0]!.difference).not.toContain("no address for /src_0");
		expect(second.text.split("\n")[1]).toBe("Not finished: no address for /mon_0/S_AXI/Reg → /cpu_0/Data");
		expect(second.bdSaved!.text).toContain("Not finished: no address for /mon_0/S_AXI/Reg → /cpu_0/Data");
	});
	it("in Japanese", async () => {
		await project("prj", "demo", ["sys"]);
		const out = await bdEdit.run({ content: "add NO_ADDRESS mon_0\n# ja" }, ctx({ ja: true, approveBlockDesign: async () => true }));
		expect(out.text).toContain("新しいブロックのアドレスセグメントにアドレスがありません: /mon_0/S_AXI/Reg → /cpu_0/Data。");
		const again = await bdEdit.run({ content: "add NO_ADDRESS mon_0\n# ja" }, ctx({ ja: true, approveBlockDesign: async () => true }));
		expect(again.bdSaved!.text).toContain("未完了: アドレスがありません: /mon_0/S_AXI/Reg → /cpu_0/Data");
	});
});

describe("GP3c a pin the request names", () => {
	it.each([false, true])("the card always carries the note, and so does the result (ja=%s)", async (ja) => {
		await project("prj", "demo", ["sys"]);
		const asked: { difference: string }[] = [];
		const out = await bdApply.run({ content: `${ADD}\n# NAMED_PIN` }, ctx({ request: "Add a monitor that watches the done flag.", approveBlockDesign: async (r) => { asked.push(r); return false; }, ...(ja ? { ja: true } : {}) }));
		const note = ja ? "依頼には `done` がありますが、この変更は /src_0/done を接続していません。" : "Your request mentions `done`; this change does not connect /src_0/done.";
		expect(asked[0]!.difference).toContain(note);
		expect(out.text).toContain(note);
		// Without the name in the request, nothing is added.
		const plain: { difference: string }[] = [];
		await bdApply.run({ content: `${ADD}\n# NAMED_PIN` }, ctx({ request: "Add a monitor.", approveBlockDesign: async (r) => { plain.push(r); return false; } }));
		expect(plain[0]!.difference).not.toContain("Your request mentions");
	});
});

describe("IL4 vivado_build points at bd_edit", () => {
	it("refusing a .bd source names bd_info and bd_edit, in English and Japanese", async () => {
		await mkdir(path.join(root, "bd"));
		await writeFile(path.join(root, "bd", "sys.bd"), "{}");
		const args = { top: "top", part: "xc7a35tcpg236-1", sources: "bd/sys.bd" };
		expect((await vivadoBuild.run(args, ctx())).text).toContain("Read a block design with bd_info and change it with bd_edit when they are offered");
		expect((await vivadoBuild.run(args, ctx({ ja: true }))).text).toContain("ブロックデザインを読むには bd_info、変更するには bd_edit を使ってください");
	});
});

describe("IL4 in a session", () => {
	const call = (name: string, body: string) => `@tool ${name}\n---\n${body}\n@end`;
	function fakeModel(replies: string[]) {
		const requests: { messages: { role: string; content: string }[] }[] = [];
		const fetchFn = (async (_u: unknown, init?: { body?: unknown }) => {
			requests.push(JSON.parse(String(init?.body)));
			const content = replies[requests.length - 1] ?? "Done.";
			return new Response(JSON.stringify({ choices: [{ message: { content }, finish_reason: "stop" }], usage: { prompt_tokens: 50, completion_tokens: 5 } }), { status: 200, headers: { "content-type": "application/json" } });
		}) as unknown as typeof fetch;
		return { fetchFn, requests };
	}
	function idleAfterWork(session: Session) {
		let worked = false;
		return new Promise<void>((resolve) => {
			const check = (e: SessionEvent) => { if (e.type !== "status") return; if (e.state !== "idle") worked = true; else if (worked) resolve(); };
			session.events.forEach(check); session.subscribe(check);
		});
	}
	it.each([false, true])("asks before applying even with allow-all on, and a no leaves the project unchanged (ja=%s)", async (ja) => {
		const p = await project("prj", "demo", ["sys"]);
		const before = await readFile(p.bd("sys"), "utf8");
		const model = fakeModel([call("bd_apply", ADD), "Not applied."]);
		const session = await createSession({
			id: "il4", agentDir: path.resolve(import.meta.dirname, "../agents/fpga"), workspace: root, server: { baseUrl: "http://fake/v1", model: "fake" },
			commands: { compile: [], simulate: [] }, runsDir: `${root}-runs`, askFirst: false, yolo: true, exec: realExec, fetchFn: model.fetchFn, ...(ja ? { responseLanguage: "ja" as const } : {}),
		});
		const proposals: Extract<SessionEvent, { type: "proposal" }>[] = [];
		session.subscribe((e) => { if (e.type === "proposal") { proposals.push(e); if (e.state === "pending") setTimeout(() => session.resolve(e.id, false), 0); } });
		const done = idleAfterWork(session);
		session.send("Add a monitor to the block design.");
		await done;
		const system = model.requests[0]!.messages.find((m) => m.role === "system")!.content;
		expect(system).toContain("bd_apply");
		const pending = proposals.find((e) => e.state === "pending");
		expect(pending?.label).toBe(ja ? "ブロックデザインに適用 (prj/demo.xpr)" : "Apply to block design (prj/demo.xpr)");
		expect(pending?.path).toBe("bd_apply: prj/demo.srcs/sources_1/bd/sys/sys.bd");
		expect(pending?.command).toBe(`${ja ? "コピーで確認した差分" : "Difference seen on a copy"}:\n${ja ? "ブロック数" : "Blocks"}: 2 → 3\n${ja ? "ブロックデザインの変更:\n追加されたブロック:" : "Block design changed compared to baseline:\nAdded cells:"}\n- mon_0\n\nTcl:\n${ADD}`);
		// The card is drawn on the bd_apply step: the proposal shares the step's id.
		const step = session.events.find((e): e is Extract<SessionEvent, { type: "step" }> => e.type === "step" && e.tool === "bd_apply");
		expect(pending?.id).toBe(step?.id);
		expect(JSON.stringify(pending?.diff)).toContain(ja ? "追加されたブロック:" : "Added cells:");
		expect(proposals.at(-1)?.state).toBe("rejected");
		const results = model.requests.at(-1)!.messages.filter((m) => m.role === "user").map((m) => m.content).join("\n");
		expect(results).toContain(ja ? "ユーザーが承認しませんでした。" : "The user declined.");
		expect(await readFile(p.bd("sys"), "utf8")).toBe(before);
		// The trial ran in the session's shared Vivado; closing the session ends it.
		expect(await calls()).toEqual(["start", "open", "trial"]);
		const pid = Number(await readFile(path.join(fakeDir, "session.pid"), "utf8"));
		await session.close();
		expect(await gone(pid)).toBe(true);
	}, 60_000);
	it.each([false, true])("SE4: bd_edit asks on its own step even with allow-all on; a no leaves the project unchanged and is kept (ja=%s)", async (ja) => {
		const p = await project("prj", "demo", ["sys"]);
		const before = await readFile(p.bd("sys"), "utf8");
		const list = "add monitor mon_0\nconnect mon_0/SLOT_0_AXIS /src_0/M_AXIS";
		const model = fakeModel([call("bd_edit", list), call("bd_edit", list), "Not applied."]);
		const session = await createSession({
			id: "se4", agentDir: path.resolve(import.meta.dirname, "../agents/fpga"), workspace: root, server: { baseUrl: "http://fake/v1", model: "fake" },
			commands: { compile: [], simulate: [] }, runsDir: `${root}-runs`, askFirst: false, yolo: true, exec: realExec, fetchFn: model.fetchFn, ...(ja ? { responseLanguage: "ja" as const } : {}),
		});
		const proposals: Extract<SessionEvent, { type: "proposal" }>[] = [];
		session.subscribe((e) => { if (e.type === "proposal") { proposals.push(e); if (e.state === "pending") setTimeout(() => session.resolve(e.id, false), 0); } });
		const done = idleAfterWork(session);
		session.send("Add a monitor on the source stream.");
		await done;
		const system = model.requests[0]!.messages.find((m) => m.role === "system")!.content;
		expect(system).toContain("bd_edit");
		const pending = proposals.filter((e) => e.state === "pending");
		expect(pending).toHaveLength(1);
		expect(pending[0]!.path).toBe("bd_edit: prj/demo.srcs/sources_1/bd/sys/sys.bd");
		expect(pending[0]!.command).toBe(`${ja ? "コピーで確認した差分" : "Difference seen on a copy"}:\n${ja ? "ブロック数" : "Blocks"}: 2 → 3\n${ja ? "ブロックデザインの変更:\n追加されたブロック:" : "Block design changed compared to baseline:\nAdded cells:"}\n- mon_0\n\n${ja ? "リスト" : "List"}:\n${list}`);
		const step = session.events.find((e): e is Extract<SessionEvent, { type: "step" }> => e.type === "step" && e.tool === "bd_edit");
		expect(pending[0]!.id).toBe(step?.id);
		// GP2b: the same list after a no is declined without a second card.
		const results = model.requests.at(-1)!.messages.filter((m) => m.role === "user").map((m) => m.content).join("\n");
		expect(results).toContain(ja ? "ユーザーが承認しませんでした。" : "The user declined.");
		expect(await readFile(p.bd("sys"), "utf8")).toBe(before);
		await session.close();
	}, 60_000);
	it.each([false, true])("GP3b: after a save the answer shows what was saved, and the save counts as the requested change (ja=%s)", async (ja) => {
		const p = await project("prj", "demo", ["sys"]);
		const before = await readFile(p.bd("sys"), "utf8");
		const model = fakeModel([call("bd_apply", ADD), "Done."]);
		const session = await createSession({
			id: "gp3b", agentDir: path.resolve(import.meta.dirname, "../agents/fpga"), workspace: root, server: { baseUrl: "http://fake/v1", model: "fake" },
			commands: { compile: [], simulate: [] }, runsDir: `${root}-runs`, askFirst: false, exec: realExec, fetchFn: model.fetchFn, ...(ja ? { responseLanguage: "ja" as const } : {}),
		});
		session.subscribe((e) => { if (e.type === "proposal" && e.state === "pending") setTimeout(() => session.resolve(e.id, true), 0); });
		const done = idleAfterWork(session);
		// A change instruction, so the no-change check runs.
		session.send("Add a monitor to the block design.");
		await done;
		expect(await readFile(p.bd("sys"), "utf8")).not.toBe(before);
		const answers = session.events.filter((e): e is Extract<SessionEvent, { type: "agent" }> => e.type === "agent").map((e) => e.text);
		expect(answers).toEqual([ja
			? "Done.\n\nbd_apply で prj/demo.srcs/sources_1/bd/sys/sys.bd に保存しました (Vivado から読み戻した内容):\n追加されたブロック:\n- mon_0"
			: "Done.\n\nSaved in prj/demo.srcs/sources_1/bd/sys/sys.bd with bd_apply, as read back from Vivado:\nAdded cells:\n- mon_0"]);
		// No reminder that nothing changed: one model call after the tool result.
		expect(model.requests).toHaveLength(2);
		await session.close();
	}, 60_000);
	it.each([false, true])("GP2b: the same Tcl after a no is declined without a card until the next message (ja=%s)", async (ja) => {
		const p = await project("prj", "demo", ["sys"]);
		const before = await readFile(p.bd("sys"), "utf8");
		const model = fakeModel([call("bd_apply", ADD), call("bd_apply", ADD), "Not applied.", "Still not applied.", call("bd_apply", ADD), "Not applied again."]);
		const session = await createSession({
			id: "gp2b", agentDir: path.resolve(import.meta.dirname, "../agents/fpga"), workspace: root, server: { baseUrl: "http://fake/v1", model: "fake" },
			commands: { compile: [], simulate: [] }, runsDir: `${root}-runs`, askFirst: false, yolo: true, exec: realExec, fetchFn: model.fetchFn, ...(ja ? { responseLanguage: "ja" as const } : {}),
		});
		const proposals: Extract<SessionEvent, { type: "proposal" }>[] = [];
		session.subscribe((e) => { if (e.type === "proposal") { proposals.push(e); if (e.state === "pending") setTimeout(() => session.resolve(e.id, false), 0); } });
		let done = idleAfterWork(session);
		// SE5: "can you add …" asks for a change, so the no-change reminder takes one reply ("Still not applied.").
		session.send("Can you add a monitor to the block design?");
		await done;
		expect(proposals.filter((e) => e.state === "pending")).toHaveLength(1);
		const second = model.requests[2]!.messages.filter((m) => m.role === "user").at(-1)!.content;
		expect(second).toContain(ja ? "ユーザーが承認しませんでした。" : "The user declined.");
		expect(session.events.some((e) => e.type === "note" && e.text.includes(ja ? "確認せずに断りました: bd_apply: prj/demo.srcs/sources_1/bd/sys/sys.bd" : "Declined without asking, as you declined the same request in this turn: bd_apply: prj/demo.srcs/sources_1/bd/sys/sys.bd"))).toBe(true);
		const from = proposals.length;
		done = new Promise<void>((resolve) => { let worked = false; session.subscribe((e) => { if (e.type !== "status") return; if (e.state !== "idle") worked = true; else if (worked) resolve(); }); });
		session.send("Try once more.");
		await done;
		expect(proposals.slice(from).filter((e) => e.state === "pending")).toHaveLength(1);
		expect(proposals.some((e) => e.state === "accepted")).toBe(false);
		expect(await readFile(p.bd("sys"), "utf8")).toBe(before);
		await session.close();
	}, 60_000);
	it.each([false, true])("GP2a: the sixth failure of one kind stops bd_apply and the app writes an honest answer (ja=%s)", async (ja) => {
		const p = await project("prj", "demo", ["sys"]);
		const before = await readFile(p.bd("sys"), "utf8");
		// Six different calls (the repeat guard sees no repeat) that fail the same way, then one more the app must not run.
		const tries = Array.from({ length: 7 }, (_, i) => call("bd_apply", `${ADD}\n# FAIL_CHANGE try ${i}`));
		const model = fakeModel([...tries, "The monitor was added."]);
		const session = await createSession({
			id: "gp2a", agentDir: path.resolve(import.meta.dirname, "../agents/fpga"), workspace: root, server: { baseUrl: "http://fake/v1", model: "fake" },
			commands: { compile: [], simulate: [] }, runsDir: `${root}-runs`, askFirst: false, exec: realExec, fetchFn: model.fetchFn, ...(ja ? { responseLanguage: "ja" as const } : {}),
		});
		const done = idleAfterWork(session);
		session.send("Add a monitor to the block design.");
		await done;
		expect((await calls()).filter((c) => c === "trial")).toHaveLength(6);
		const answers = session.events.filter((e): e is Extract<SessionEvent, { type: "agent" }> => e.type === "agent").map((e) => e.text);
		expect(answers).toHaveLength(1);
		expect(answers[0]).toContain(ja ? "何も変更していません。同じ種類のエラー (set_property: invalid command name _) で 6 回失敗したため" : "Nothing was changed. bd_apply was stopped for this turn after 6 failures of the same kind (set_property: invalid command name _).");
		expect(answers[0]).toContain('invalid command name "bogus"');
		expect(answers[0]).not.toContain("was added");
		const third = model.requests[3]!.messages.filter((m) => m.role === "user").at(-1)!.content;
		expect(third).toContain(ja ? "同じ種類のエラー (set_property: invalid command name _) で 3 回失敗しました" : "bd_apply failed 3 times with the same kind of error (set_property: invalid command name _).");
		expect(await readFile(p.bd("sys"), "utf8")).toBe(before);
		await session.close();
	}, 60_000);
});

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function until(check: () => boolean, ms = 10_000): Promise<boolean> {
	for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 100))) if (check()) return true;
	return false;
}
const gone = (pid: number) => until(() => !alive(pid));

describe("IL5c one Vivado per session", () => {
	const shells: BdVivado[] = [];
	const shared = (options?: ConstructorParameters<typeof BdVivado>[0]) => { const v = new BdVivado(options); shells.push(v); return v; };
	afterEach(async () => { await Promise.all(shells.splice(0).map((v) => v.close())); delete process.env.AGENT_BENCH_BD_SESSION; });
	const sessionPid = async () => Number(await readFile(path.join(fakeDir, "session.pid"), "utf8"));
	const openedCopies = async () => (await readFile(path.join(fakeDir, "opened.log"), "utf8")).split("\n").filter(Boolean);

	it("starts Vivado and opens the copy once; later bd_info calls reuse them", async () => {
		await project("hw prj", "demo", ["sys"]);
		const v = shared();
		for (let i = 0; i < 3; i++) {
			const out = await bdInfo.run({}, ctx({ bdVivado: v }));
			expect(out.ok, out.text).toBe(true);
			expect(out.text).toContain("Block design hw prj/demo.srcs/sources_1/bd/sys/sys.bd of hw prj/demo.xpr (read from a copy; the project was not opened):");
			expect(out.text).toContain("/src_0  vendor:ip:source:1.0");
		}
		expect(await calls()).toEqual(["start", "open", "info", "info", "info"]);
		expect(v.stats).toEqual({ starts: 1, opens: 1, restores: 0, restarts: 0 });
		expect((await openedCopies())[0]).toMatch(/agentbench-bd-[^/]*\/hw prj\/demo\.xpr$/);
	});
	it("a trial changes only the copy, which is put back before the next call", async () => {
		const p = await project("prj", "demo", ["sys"]);
		const before = await readFile(p.bd("sys"), "utf8");
		const v = shared();
		const out = await bdApply.run({ content: ADD }, ctx({ bdVivado: v, approveBlockDesign: async () => false }));
		expect(out.text).toBe("The user declined. Nothing was applied to prj/demo.srcs/sources_1/bd/sys/sys.bd. Do not repeat the change; ask what they want instead.");
		expect(await readFile(p.bd("sys"), "utf8")).toBe(before);
		const info = await bdInfo.run({}, ctx({ bdVivado: v }));
		expect(info.text).not.toContain("mon_0");
		const failed = await bdApply.run({ content: `${ADD}\n# FAIL_CHANGE` }, ctx({ bdVivado: v, approveBlockDesign: async () => true }));
		expect(failed.text).toMatch(/^The Tcl failed on a copy: line 2: invalid command name "bogus"\n"bogus" is not available in bd_apply\. .*\nThe project was not touched\. Log: \.agentbench\/bd\/prj_demo-sys\/[^/]+\/copy\/apply\.log$/s);
		const log = failed.text.match(/Log: (\S+)$/)![1]!;
		expect(await readFile(path.join(root, log), "utf8")).toContain("AB_ERROR change line 2");
		expect(await calls()).toEqual(["start", "open", "trial", "restore", "info", "trial"]);
		expect(v.stats).toEqual({ starts: 1, opens: 1, restores: 1, restarts: 0 });
	});
	it("a failed System ILA trial is not left in the copy (Vivado's internal design kept it open before)", async () => {
		await project("prj", "demo", ["sys"]);
		const v = shared();
		const ila = "create_bd_cell -type ip -vlnv xilinx.com:ip:system_ila:1.1 ila_core\n# FAIL_CHANGE";
		for (let i = 0; i < 2; i++) {
			const out = await bdApply.run({ content: ila }, ctx({ bdVivado: v, approveBlockDesign: async () => true }));
			expect(out.text).toMatch(/^The Tcl failed on a copy: line 2: invalid command name "bogus"/);
		}
		const info = await bdInfo.run({}, ctx({ bdVivado: v }));
		expect(info.text).not.toContain("ila_core");
		expect(v.stats).toEqual({ starts: 1, opens: 1, restores: 2, restarts: 0 });
	});
	it("a design that stays open after closing makes Vivado restart with a new copy", async () => {
		await project("prj", "demo", ["sys"]);
		const v = shared();
		const out = await bdApply.run({ content: `${ADD}\n# STICKY_DESIGN\n# FAIL_CHANGE` }, ctx({ bdVivado: v, approveBlockDesign: async () => true }));
		expect(out.ok).toBe(false);
		const info = await bdInfo.run({}, ctx({ bdVivado: v }));
		expect(info.ok, info.text).toBe(true);
		expect(info.text).not.toContain("mon_0");
		expect(await calls()).toEqual(["start", "open", "trial", "restore", "start", "open", "info"]);
		expect(v.stats).toMatchObject({ starts: 2, opens: 2, restarts: 1 });
		expect(existsSync((await openedCopies())[0]!)).toBe(false);
	});
	it("after an approved change the project is copied again; the real change still runs in its own batch Vivado", async () => {
		const p = await project("prj", "demo", ["sys"]);
		const v = shared();
		const out = await bdApply.run({ content: ADD }, ctx({ bdVivado: v, approveBlockDesign: async () => true }));
		expect(out.ok, out.text).toBe(true);
		expect(await readFile(p.bd("sys"), "utf8")).toContain("cell mon_0 vendor:ip:monitor:1.0");
		const info = await bdInfo.run({}, ctx({ bdVivado: v }));
		expect(info.text).toContain("/mon_0  vendor:ip:monitor:1.0");
		expect(await calls()).toEqual(["start", "open", "trial", "project", "start", "open", "info"]);
		expect(v.stats).toMatchObject({ starts: 2, opens: 2, restarts: 1 });
		const copies = await openedCopies();
		expect(copies).toHaveLength(2);
		expect(existsSync(copies[0]!)).toBe(false);
	});
	it("if the shared Vivado dies, that call and the rest of the session use a one-shot Vivado", async () => {
		await project("prj", "demo", ["sys"]);
		const v = shared();
		const out = await bdApply.run({ content: `${ADD}\n# DIE_SESSION` }, ctx({ bdVivado: v, approveBlockDesign: async () => false }));
		expect(out.text).toMatch(/^The user declined\./);
		expect(v.usable).toBe(false);
		expect((await bdInfo.run({}, ctx({ bdVivado: v }))).ok).toBe(true);
		expect(await calls()).toEqual(["start", "open", "trial", "copy", "info"]);
		expect(existsSync((await openedCopies())[0]!)).toBe(false);
	});
	it("a Vivado that cannot start falls back at once", async () => {
		await project("prj", "demo", ["sys"]);
		const v = shared({ startMs: 2_000 });
		await writeFile(path.join(fakeDir, "session.cjs"), "setInterval(() => {}, 1000);\n");
		const out = await bdInfo.run({}, ctx({ bdVivado: v }));
		expect(out.ok, out.text).toBe(true);
		expect(v.usable).toBe(false);
		expect(await calls()).toEqual(["info"]);
	});
	it("a copy names its owner process, and copies left by a stopped app are deleted", async () => {
		await project("prj", "demo", ["sys"]);
		const v = shared();
		expect((await bdInfo.run({}, ctx({ bdVivado: v }))).ok).toBe(true);
		const copy = (await openedCopies())[0]!;
		const copyRoot = copy.slice(0, copy.indexOf("/", copy.indexOf("agentbench-bd-")));
		expect(await readFile(path.join(copyRoot, ".agentbench-owner"), "utf8")).toBe(String(process.pid));
		const tmp = await mkdtemp(path.join(os.tmpdir(), "ab-sweep-"));
		try {
			const dead = spawnSync(process.execPath, ["-e", "0"]).pid!;
			const make = async (name: string, owner?: string, ageMs = 0) => {
				await mkdir(path.join(tmp, name, "prj"), { recursive: true });
				if (owner !== undefined) await writeFile(path.join(tmp, name, ".agentbench-owner"), owner);
				if (ageMs) { const t = new Date(Date.now() - ageMs); await utimes(path.join(tmp, name), t, t); }
			};
			await make("agentbench-bd-dead", String(dead));
			await make("agentbench-bd-mine", String(process.pid));
			await make("agentbench-bd-old", undefined, 2 * 24 * 60 * 60 * 1000);
			await make("agentbench-bd-new");
			await make("other-dead", String(dead));
			const removed = (await sweepStaleCopies(tmp)).map((p) => path.basename(p)).sort();
			expect(removed).toEqual(["agentbench-bd-dead", "agentbench-bd-old"]);
			expect((await readdir(tmp)).sort()).toEqual(["agentbench-bd-mine", "agentbench-bd-new", "other-dead"]);
		} finally { await rm(tmp, { recursive: true, force: true }); await v.close(); }
	});
	it("close and the idle timeout end Vivado and delete the copy; the next call starts again", async () => {
		await project("prj", "demo", ["sys"]);
		const v = shared({ idleMs: 300 });
		expect((await bdInfo.run({}, ctx({ bdVivado: v }))).ok).toBe(true);
		const first = await sessionPid();
		expect(await gone(first)).toBe(true);
		const copy = (await openedCopies())[0]!;
		expect(await until(() => !existsSync(copy))).toBe(true);
		expect((await bdInfo.run({}, ctx({ bdVivado: v }))).ok).toBe(true);
		expect(v.stats.starts).toBe(2);
		const second = await sessionPid();
		await v.close();
		expect(await gone(second)).toBe(true);
		expect(existsSync((await openedCopies())[1]!)).toBe(false);
	}, 30_000);
	it("when the app exits, its shared Vivado ends and the copy is deleted", async () => {
		await project("prj", "demo", ["sys"]);
		const script = path.join(fakeDir, "exit.mts");
		const src = (f: string) => pathToFileURL(path.resolve(import.meta.dirname, "../src", f)).href;
		await writeFile(script, [
			`import { bdInfo } from ${JSON.stringify(src("tools/block_design.ts"))};`,
			`import { BdVivado } from ${JSON.stringify(src("tools/bd_vivado.ts"))};`,
			`import { realExec } from ${JSON.stringify(src("tools/exec.ts"))};`,
			`const out = await bdInfo.run({}, { workspace: ${JSON.stringify(root)}, exec: realExec, commands: { compile: [], simulate: [] }, bdVivado: new BdVivado() });`,
			"if (!out.ok) { console.error(out.text); process.exit(3); }",
			"process.exit(0);",
		].join("\n"));
		const run = spawnSync(process.execPath, ["--import", "tsx", script], { cwd: path.resolve(import.meta.dirname, ".."), encoding: "utf8", timeout: 60_000 });
		expect(run.status, run.stderr).toBe(0);
		expect(await calls()).toEqual(["start", "open", "info"]);
		expect(await gone(await sessionPid())).toBe(true);
		expect(existsSync((await openedCopies())[0]!)).toBe(false);
	}, 90_000);
	it("AGENT_BENCH_BD_SESSION=off keeps the one-shot path", async () => {
		await project("prj", "demo", ["sys"]);
		process.env.AGENT_BENCH_BD_SESSION = "off";
		expect((await bdInfo.run({}, ctx({ bdVivado: shared() }))).ok).toBe(true);
		expect(await calls()).toEqual(["info"]);
	});
});

describe("GP1a lists longer than 500 items", () => {
	const LIMIT = "set_param tcl.collectionResultDisplayLimit 0";
	const shells: BdVivado[] = [];
	afterEach(async () => { await Promise.all(shells.splice(0).map((v) => v.close())); });
	const scripts = async (rel: string) => {
		const out: string[] = [];
		const walk = async (dir: string) => { for (const e of await readdir(dir, { withFileTypes: true })) { const p = path.join(dir, e.name); if (e.isDirectory()) await walk(p); else if (e.name === rel) out.push(await readFile(p, "utf8")); } };
		await walk(path.join(root, ".agentbench/bd"));
		return out;
	};
	// Vivado turns a collection of more than 500 objects into a list only with this parameter; the agent's Tcl cannot set it.
	it("the one-shot route lifts the limit before bd_info and before the change, outside the safe interpreter", async () => {
		await project("prj", "demo", ["sys"]);
		expect((await bdInfo.run({}, ctx())).ok).toBe(true);
		const [info] = await scripts("bd_info.tcl");
		expect(info!.indexOf(LIMIT)).toBeGreaterThan(-1);
		expect(info!.indexOf(LIMIT)).toBeLessThan(info!.indexOf("Block design:"));
		await bdApply.run({ content: ADD }, ctx({ approveBlockDesign: async () => false }));
		const [apply] = await scripts("apply.tcl");
		expect(apply!.indexOf(LIMIT)).toBeGreaterThan(-1);
		expect(apply!.indexOf(LIMIT)).toBeLessThan(apply!.indexOf("set _ab_s [_ab_safe_interp]"));
		expect(SAFE_BD_TCL).not.toContain("set_param");
	});
	it("the shared route lifts it too", async () => {
		await project("prj", "demo", ["sys"]);
		const v = new BdVivado(); shells.push(v);
		expect((await bdInfo.run({}, ctx({ bdVivado: v }))).ok).toBe(true);
		await bdApply.run({ content: ADD }, ctx({ bdVivado: v, approveBlockDesign: async () => false }));
		const [info] = await scripts("bd_info.session.tcl");
		const [apply] = await scripts("apply.session.tcl");
		expect(info!.indexOf(LIMIT)).toBeLessThan(info!.indexOf("Block design:"));
		expect(info!.indexOf(LIMIT)).toBeGreaterThan(-1);
		expect(apply!.indexOf(LIMIT)).toBeGreaterThan(-1);
		expect(apply!.indexOf(LIMIT)).toBeLessThan(apply!.indexOf("set _ab_s [_ab_safe_interp]"));
	});
});

describe("GP1b warnings of a change that worked", () => {
	it.each([false, true])("CRITICAL WARNING lines after the change reach the card and the result; earlier ones do not (ja %s)", async (ja) => {
		await project("prj", "demo", ["sys"]);
		const cards: string[] = [];
		const out = await bdApply.run({ content: `${ADD}\n# WARN_CRIT` }, ctx({ ja, approveBlockDesign: async (r) => { cards.push(r.difference); return true; } }));
		expect(out.ok, out.text).toBe(true);
		const line = `${ja ? "Vivado の警告" : "Vivado warned"}: CRITICAL WARNING: [BD 41-2559] AXI interface port /S_0 is not associated to any clock port.`;
		expect(cards[0]).toContain(line);
		expect(out.text).toContain(line);
		expect(cards[0]).not.toContain("from opening the project");
		expect(cards[0]).not.toContain("from reading the design back");
	});
});
