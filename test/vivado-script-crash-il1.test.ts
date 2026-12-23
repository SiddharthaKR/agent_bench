// IL1: `vivado -mode tcl -source x.tcl` exits 0 even when x.tcl stops with a Tcl error. run_shell and project commands
// must report such a crash as a failure, with the first error line, the script and line, and the log line on top.
// Synthetic logs only.
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildProjectCommandTools } from "../src/project-tools.ts";
import { runShell } from "../src/tools/run_shell.ts";
import { scriptCrash, sourcedScripts } from "../src/tools/xilinx_digest.ts";
import { checkVivadoClaims } from "../src/vivado-claims.ts";
import type { SessionEvent } from "../src/shared/api.ts";
import type { ProjectConfig } from "../src/project.ts";
import type { ToolContext } from "../src/types.ts";

const BANNER = ["", "****** Vivado v2025.2 (64-bit)", "  **** SW Build 1 on Fri Nov 14 19:35:11 GMT 2025", "    ** Copyright 1986-2022 Xilinx, Inc. All Rights Reserved.", ""];
const filler = (n: number) => Array.from({ length: n }, (_, i) => `INFO: [Common 17-1] step ${i + 1}`);
/** Vivado's report of an uncaught error in a sourced script: message, `while executing`, the command, `(file ... line N)`. */
const trace = (file: string, line: number, message = 'invalid command name "make_widget"') => [message, "    while executing", '"make_widget -n 4"', `    (file "${file}" line ${line})`, "Vivado% INFO: [Common 17-206] Exiting Vivado at Tue Dec 22 10:00:00 2026..."];

let root: string;
let ctx: ToolContext;
beforeEach(async () => {
	root = await mkdtemp(path.join(os.tmpdir(), "il1-"));
	ctx = { workspace: root, commands: { compile: [], simulate: [] } } as unknown as ToolContext;
	// A stand-in for vivado: prints out.txt and exits with the code given after --code.
	await writeFile(path.join(root, "fake_vivado.cjs"), "const fs=require('fs');process.stdout.write(fs.readFileSync('out.txt','utf8'));process.exit(Number(process.argv[process.argv.indexOf('--code')+1]||0));\n");
});
afterEach(async () => { await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); });
const out = (lines: string[]) => writeFile(path.join(root, "out.txt"), `${lines.join("\n")}\n`);
const shell = (source: string, code = 0, extra: Partial<ToolContext> = {}) => runShell.run({ command: `node fake_vivado.cjs -mode tcl -source ${source} --code ${code}` }, { ...ctx, ...extra });

describe("IL1 scriptCrash", () => {
	it("reads -source scripts, quoted or not, with Windows paths", () => {
		expect(sourcedScripts('vivado -mode batch -source "C:\\My Proj\\make it.tcl" -source b.tcl -tclargs x')).toEqual(["C:\\My Proj\\make it.tcl", "b.tcl"]);
		expect(sourcedScripts("vivado -mode tcl -source 'scripts/a.tcl'")).toEqual(["scripts/a.tcl"]);
		expect(sourcedScripts("vivado -mode batch")).toEqual([]);
	});
	it("finds the first error, script, line and output line of a crash", () => {
		const lines = [...BANNER, ...filler(3), ...trace("scripts/widget.tcl", 7)];
		expect(scriptCrash("vivado -mode tcl -source scripts/widget.tcl", lines.join("\n"))).toEqual({ script: "scripts/widget.tcl", line: 7, message: 'invalid command name "make_widget"', outputLine: 9 });
		// Windows separators and ./ on either side still name the same script.
		const win = [...BANNER, ...trace("scripts\\widget.tcl", 2)].join("\r\n");
		expect(scriptCrash("vivado -source ./scripts/widget.tcl", win)?.line).toBe(2);
	});
	it("joins a message that runs over several lines, up to 200 characters", () => {
		const long = ['invalid command name "', ...Array.from({ length: 60 }, (_, i) => `  "key${i}": "${"v".repeat(20)}",`), '"'];
		const lines = [...BANNER, "# {", '#   "key0": 1', ...long, "    while executing", '"{', '  "key0": ..."', '    (file "data.json" line 1)'];
		const crash = scriptCrash("vivado -mode tcl -source data.json", lines.join("\n"))!;
		expect(crash.message.startsWith('invalid command name " "key0": "vvvv')).toBe(true);
		expect(crash.message.length).toBeLessThanOrEqual(200);
		expect(crash.outputLine).toBe(BANNER.length + 3);
	});
	it("ignores an error the script caught, and one from a file it did not source", () => {
		// Caught inside the script: the trace stops at the catch and never reaches (file "<script>" ...).
		const caught = [...BANNER, 'can\'t read "x": no such variable', "    while executing", '"puts $x"', "caught it, carrying on", "done"];
		expect(scriptCrash("vivado -mode batch -source run.tcl", caught.join("\n"))).toBeUndefined();
		// Printed from errorInfo of another file the script sourced inside catch.
		const other = [...BANNER, ...trace("helpers/other.tcl", 4), "done"];
		expect(scriptCrash("vivado -mode batch -source run.tcl", other.join("\n"))).toBeUndefined();
		expect(scriptCrash("vivado -mode batch -source run.tcl", [...BANNER, ...filler(5)].join("\n"))).toBeUndefined();
	});
});

describe("IL1 run_shell", () => {
	it("fails a long crash (log summary on) and puts the error, script, line and log line first", async () => {
		await out([...BANNER, ...filler(120), ...trace("widget.tcl", 3)]);
		const r = await shell("widget.tcl");
		expect(r.ok).toBe(false);
		expect(r.text.split("\n")[0]).toBe(`Vivado stopped at widget.tcl line 3: invalid command name "make_widget" (line ${BANNER.length + 121} of the log). The exit code was 0 only because Vivado keeps running after a script error; nothing after that line ran.`);
		expect(r.text).toMatch(/\| log: \.agentbench\/logs\/vivado-\d{8}-\d{6}\.log \|/);
	});
	it("fails a short crash and a crash with the log summary off", async () => {
		await out([...BANNER, ...filler(2), ...trace("widget.tcl", 3)]);
		const short = await shell("widget.tcl");
		expect(short.ok).toBe(false);
		expect(short.text).toMatch(/^Vivado stopped at widget\.tcl line 3: invalid command name "make_widget" \(line 8 of the output\)\./);
		expect(short.text).toContain("Exit code: 0");
		await out([...BANNER, ...filler(120), ...trace("widget.tcl", 3)]);
		const off = await shell("widget.tcl", 0, { vivadoLogDigest: false } as Partial<ToolContext>);
		expect(off.ok).toBe(false);
		expect(off.text).toMatch(/^Vivado stopped at widget\.tcl line 3: .* \(line 126 of the output\)\./);
	});
	it("handles a quoted Windows path with spaces", async () => {
		await mkdir(path.join(root, "my scripts"));
		await out([...BANNER, ...trace("my scripts\\make it.tcl", 5)]);
		const r = await shell('"my scripts\\make it.tcl"');
		expect(r.ok).toBe(false);
		expect(r.text).toMatch(/^Vivado stopped at my scripts\\make it\.tcl line 5:/);
	});
	it("keeps a caught error, a normal run and a non-zero exit as they were", async () => {
		await out([...BANNER, 'can\'t read "x": no such variable', "    while executing", '"puts $x"', "caught; carrying on"]);
		expect((await shell("run.tcl")).ok).toBe(true);
		await out([...BANNER, ...filler(4)]);
		const normal = await shell("run.tcl");
		expect(normal.ok).toBe(true);
		expect(normal.text.startsWith("Exit code: 0")).toBe(true);
		await out([...BANNER, ...trace("run.tcl", 2)]);
		const failed = await shell("run.tcl", 1);
		expect(failed.ok).toBe(false);
		expect(failed.text.startsWith("Exit code: 1")).toBe(true);
	});
	it("says it in Japanese", async () => {
		await out([...BANNER, ...trace("widget.tcl", 3)]);
		const r = await shell("widget.tcl", 0, { ja: true });
		expect(r.ok).toBe(false);
		expect(r.text.split("\n")[0]).toBe(`Vivado は widget.tcl の 3 行目で止まりました: invalid command name "make_widget"（出力の ${BANNER.length + 1} 行目）。Vivado はスクリプトのエラーの後も動き続けるため終了コードは 0 でしたが、その行より後は実行されていません。`);
	});
});

describe("IL1 project command", () => {
	it("fails a crashed script run by a project command", async () => {
		await out([...BANNER, ...filler(2), ...trace("widget.tcl", 3)]);
		const config = { commands: [{ name: "make_widget", label: "Make widget", run: "node fake_vivado.cjs -mode batch -source widget.tcl --code 0", seconds: 30, agentTool: true }] } as unknown as ProjectConfig;
		const [tool] = buildProjectCommandTools(config);
		const r = await tool!.run({}, ctx);
		expect(r.ok).toBe(false);
		expect(r.text).toMatch(/^Vivado stopped at widget\.tcl line 3: invalid command name "make_widget"/);
	});
});

describe("IL1 claim check", () => {
	it("a claim after a crashed run is unsupported once the run is a failure", () => {
		const step = (id: string, tool: string, status: "ok" | "error", call: string): SessionEvent => ({ type: "step", id, tool, target: "", status, thinking: "", call, result: "" });
		const answer = "The widget block has been added to the block design.";
		const edit = step("a", "write_file", "ok", "path: add.tcl");
		expect(checkVivadoClaims(answer, [edit, step("b", "run_shell", "ok", "command: vivado -mode tcl -source add.tcl")] as never)[0]?.supported).toBe(true);
		expect(checkVivadoClaims(answer, [edit, step("b", "run_shell", "error", "command: vivado -mode tcl -source add.tcl")] as never)[0]?.supported).toBe(false);
	});
});
