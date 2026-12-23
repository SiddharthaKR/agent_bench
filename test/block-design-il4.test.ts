// IL4: bd_info and bd_apply on synthetic Vivado projects with a fake Vivado. The fake reads the generated script, keeps
// its block design as "cell <name> <vlnv>" lines and writes write_bd_tcl-style scripts, so the real diff is exercised.
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { bdApply, bdInfo, blockDesignProjects, refusedBdCommands, withBlockDesignTools } from "../src/tools/block_design.ts";
import { vivadoBuild } from "../src/tools/vivado_build.ts";
import { createSession } from "../src/session.ts";
import type { Session } from "../src/shared/engine.ts";
import type { SessionEvent } from "../src/shared/api.ts";
import { realExec } from "../src/tools/exec.ts";
import type { ToolContext, ToolSpec } from "../src/types.ts";

const FAKE = String.raw`const fs = require("fs"), path = require("path");
const a = process.argv.slice(2);
const script = fs.readFileSync(a[a.indexOf("-source") + 1], "utf8");
fs.appendFileSync(path.join(__dirname, "calls.log"), (script.includes("AB_STEP_reopen") ? "copy" : script.includes("AB_STEP_open") ? "project" : "info") + "\n");
const braces = (re) => [...script.matchAll(re)].map((m) => m[1]);
const bd = braces(/open_bd_design \{([^}]+)\}/g)[0];
const tcl = (cells) => "proc create_root_design { parentCell } {\n" + cells.map(([n, v]) => "  set " + n + " [ create_bd_cell -type ip -vlnv " + v + " " + n + " ]\n").join("") + "}\ncreate_root_design \"\"\n";
const read = () => fs.readFileSync(bd, "utf8").split("\n").filter(Boolean).map((l) => l.split(" ").slice(1));
if (!script.includes("AB_STEP_open")) {
  fs.mkdirSync("reports", { recursive: true });
  fs.writeFileSync("reports/bd_info.txt", "Block design: " + path.basename(bd, ".bd") + "\n== Cells\n" + read().map(([n, v]) => "/" + n + "  " + v).join("\n") + "\n");
  console.log("Wrote reports/bd_info.txt");
  process.exit(0);
}
const writes = braces(/write_bd_tcl -force \{([^}]+)\}/g);
const change = fs.readFileSync(braces(/open \{([^}]+)\} r/g)[0], "utf8");
const cells = read();
fs.writeFileSync(writes[0], tcl(cells));
console.log("AB_STEP_change");
if (change.includes("FAIL_CHANGE")) { console.log('AB_ERROR change line 2: invalid command name "bogus"'); process.exit(2); }
const added = [...change.matchAll(/create_bd_cell -type ip -vlnv (\S+) (\w+)/g)].map((m) => [m[2], m[1]]);
if (change.includes("FAIL_VALIDATE")) { console.log("ERROR: [BD 41-758] The following clock pins are not connected"); console.log("AB_ERROR validate: validation failed"); process.exit(3); }
const next = [...cells, ...added];
if (change.includes("CRASH_PROJECT") && !script.includes("AB_STEP_reopen")) { fs.writeFileSync(bd, "half written\n"); console.log("ERROR: [Common 17-39] crashed"); process.exit(1); }
fs.writeFileSync(bd, next.map(([n, v]) => "cell " + n + " " + v).join("\n") + "\n");
fs.writeFileSync(writes[1], tcl(next));
console.log("AB_DONE");
process.exit(0);
`;

let root: string;
let fakeDir: string;
const saved = process.env.AGENT_BENCH_VIVADO;
beforeEach(async () => {
	root = await mkdtemp(path.join(os.tmpdir(), "il4 ws "));
	fakeDir = await mkdtemp(path.join(os.tmpdir(), "il4-fake-"));
	await writeFile(path.join(fakeDir, "fake.cjs"), FAKE);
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
		expect((await withBlockDesignTools(base, root)).map((s) => s.name)).toEqual(["bd_info", "bd_apply"]);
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
		expect(validate.text).toMatch(/^コピーで validate_bd_design が失敗しました: validation failed\nERROR: \[BD 41-758\] The following clock pins are not connected\nプロジェクトには触れていません。 ログ: \.agentbench\/bd\/prj_demo-sys\/[^/]+\/copy\/apply\.log$/);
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

describe("IL4 vivado_build points at bd_apply", () => {
	it("refusing a .bd source names bd_info and bd_apply, in English and Japanese", async () => {
		await mkdir(path.join(root, "bd"));
		await writeFile(path.join(root, "bd", "sys.bd"), "{}");
		const args = { top: "top", part: "xc7a35tcpg236-1", sources: "bd/sys.bd" };
		expect((await vivadoBuild.run(args, ctx())).text).toContain("Read a block design with bd_info and change it with bd_apply when they are offered");
		expect((await vivadoBuild.run(args, ctx({ ja: true }))).text).toContain("ブロックデザインを読むには bd_info、変更するには bd_apply を使ってください");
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
		expect(pending?.command).toBe(`${ja ? "コピーで確認した差分" : "Difference seen on a copy"}:\n${ja ? "ブロック数" : "Blocks"}: 2 → 3\nBlock design changed compared to baseline:\nAdded cells:\n- mon_0\n\nTcl:\n${ADD}`);
		// The card is drawn on the bd_apply step: the proposal shares the step's id.
		const step = session.events.find((e): e is Extract<SessionEvent, { type: "step" }> => e.type === "step" && e.tool === "bd_apply");
		expect(pending?.id).toBe(step?.id);
		expect(JSON.stringify(pending?.diff)).toContain("Added cells:");
		expect(proposals.at(-1)?.state).toBe("rejected");
		const results = model.requests.at(-1)!.messages.filter((m) => m.role === "user").map((m) => m.content).join("\n");
		expect(results).toContain(ja ? "ユーザーが承認しませんでした。" : "The user declined.");
		expect(await readFile(p.bd("sys"), "utf8")).toBe(before);
	}, 60_000);
});
