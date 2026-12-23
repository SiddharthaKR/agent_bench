// RV6: tcl_check runs a model-written Tcl script in Tcl's safe interpreter, in a temporary folder, against a sample timing
// report the harness supplies; offered only when the user turns it on in Settings. Synthetic scripts only.
import { spawnSync } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runTclCheck, sampleMismatches, tclCheck, tclCheckRan, withTclCheck, SAMPLE_TIMING_REPORT } from "../src/tools/tcl_check.ts";
import { editHints } from "../src/tools/edit_hints.ts";
import { realExec } from "../src/tools/index.ts";
import { readFile as readFileTool } from "../src/tools/read_file.ts";
import type { ToolContext } from "../src/types.ts";
import type { SessionEvent } from "../src/shared/api.ts";
import { buildWalkthrough } from "../src/walkthrough.ts";
import { createSession, noAvailableCheck } from "../src/session.ts";
import type { Session } from "../src/shared/engine.ts";

const hasTclsh = spawnSync("tclsh", [], { input: "puts ok", windowsHide: true }).stdout?.toString().trim() === "ok";

let root: string;
let ctx: ToolContext;
beforeEach(async () => {
	root = await mkdtemp(path.join(os.tmpdir(), "rv6-"));
	ctx = { workspace: root, exec: realExec, commands: { compile: [], simulate: [] } } as ToolContext;
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); await rm(`${root}-runs`, { recursive: true, force: true }); });
const put = (rel: string, text: string) => writeFile(path.join(root, rel), text);

/** A typical report parser: the Design Timing Summary table, WNS 1st and WHS 5th value after the dash line. */
const PARSER = `set rpt [lindex $argv 0]
set f [open $rpt r]
set lines [split [read $f] "\\n"]
close $f
set wns NA; set whs NA
set i [lsearch -regexp $lines {WNS\\(ns\\)}]
if {$i >= 0} {
  set values [lindex $lines [expr {$i + 2}]]
  set wns [lindex $values 0]; set whs [lindex $values 4]
}
puts "WNS=$wns WHS=$whs"
`;

describe.skipIf(!hasTclsh)("RV6 tcl_check with tclsh", () => {
	it("runs a plain-Tcl report parser against the sample report and shows its output, in English and Japanese", async () => {
		await put("check_timing.tcl", PARSER);
		const r = await tclCheck.run({ path: "check_timing.tcl" }, ctx);
		expect(r.ok).toBe(true);
		expect(r.text).toContain("WNS=0.412 WHS=0.031");
		expect(r.text).toMatch(/^Ran check_timing\.tcl in Tcl safe mode against a sample timing report \(exit code 0\)\./);
		expect(r.text).toContain("plain-Tcl part only, not a Vivado run");
		const ja = await tclCheck.run({ path: "check_timing.tcl" }, { ...ctx, ja: true });
		expect(ja.text).toMatch(/^check_timing\.tcl を Tcl のセーフモードでサンプルのタイミングレポートに対して実行しました（終了コード 0）。/);
		expect(ja.text).toContain("WNS=0.412 WHS=0.031");
	});
	it("reads the sample report in place of a report path written in the script, and says so", async () => {
		await put("t.tcl", PARSER.replace("set rpt [lindex $argv 0]", "set rpt reports/base_wrapper_timing_summary_routed.rpt"));
		const r = await tclCheck.run({ path: "t.tcl" }, ctx);
		expect(r.ok).toBe(true);
		expect(r.text).toContain("WNS=0.412");
		expect(r.text).toContain("It opened reports/base_wrapper_timing_summary_routed.rpt; the sample report was read instead.");
	});
	it("reports a Tcl error with its line, and a non-zero exit", async () => {
		await put("t.tcl", "puts start\nset x [expr {1 +}]\nputs never\n");
		const r = await tclCheck.run({ path: "t.tcl" }, ctx);
		expect(r.ok).toBe(false);
		expect(r.text).toMatch(/^t\.tcl stopped with a Tcl error at line 2: /);
		expect(r.text).toContain("start");
		expect(r.text).not.toContain("never");
		await put("e.tcl", "puts bye\nexit 3\n");
		const e = await tclCheck.run({ path: "e.tcl" }, ctx);
		expect(e.ok).toBe(false);
		expect(e.text).toMatch(/^e\.tcl exited with code 3/);
		expect(e.text).toContain("bye");
		await put("z.tcl", "puts done\nexit 0\n");
		expect((await tclCheck.run({ path: "z.tcl" }, ctx)).ok).toBe(true);
	});
	it("says not checkable here, never failed, when the script calls a Vivado command", async () => {
		await put("v.tcl", "puts before\nopen_run impl_1\nreport_timing_summary -file r.rpt\n");
		for (const ja of [false, true]) {
			const r = await tclCheck.run({ path: "v.tcl" }, { ...ctx, ja });
			expect(r.ok).toBe(true);
			expect(r.text).toContain(ja ? "ここでは確認できません" : "Not checkable here");
			expect(r.text).toContain("open_run");
			expect(r.text).toContain(ja ? "2 行目" : "line 2");
			expect(r.text).not.toMatch(/failed|失敗/);
		}
	});
	it("says the output does not match the sample when a parser prints no value or the wrong one, in English and Japanese", async () => {
		// The usual mistakes: a name: value search in a table report, and taking the column after WNS (TNS) as WHS.
		await put("empty.tcl", PARSER.replace(/set i \[lsearch[\s\S]*?\n}\n/, "regexp {WNS:\\s*(\\S+)} $lines -> wns\nregexp {WHS:\\s*(\\S+)} $lines -> whs\n"));
		const empty = await tclCheck.run({ path: "empty.tcl" }, ctx);
		expect(empty.ok).toBe(false);
		expect(empty.text).toMatch(/^empty\.tcl ran \(exit code 0\), but its output does not match the sample report: WNS printed no number, WHS printed no number\./);
		expect(empty.text).toContain("The sample report's Design Timing Summary has WNS 0.412 ns, TNS 0.000 ns, WHS 0.031 ns and THS 0.000 ns.");
		expect(empty.text).toContain("WNS=NA WHS=NA");
		await put("col.tcl", PARSER.replace("set whs [lindex $values 4]", "set whs [lindex $values 1]"));
		const col = await tclCheck.run({ path: "col.tcl" }, { ...ctx, ja: true });
		expect(col.ok).toBe(false);
		expect(col.text).toMatch(/^col\.tcl は実行できました（終了コード 0）が、出力がサンプルレポートと合いません（does not match the sample report）: WHS が 0\.000。/);
		expect(col.text).toContain("サンプルレポートの Design Timing Summary は WNS 0.412 ns");
		// Right values (also in ps) pass, and the reference line is shown with them.
		await put("ps.tcl", PARSER.replace('puts "WNS=$wns WHS=$whs"', 'puts "WNS: [expr {round($wns * 1000)}] ps, WHS: [expr {round($whs * 1000)}] ps"'));
		const ps = await tclCheck.run({ path: "ps.tcl" }, ctx);
		expect(ps.ok).toBe(true);
		expect(ps.text).toContain("WNS: 412 ps, WHS: 31 ps");
	});
	it("says not checkable here for a simulator command too", async () => {
		await put("wave.tcl", "vsim work.tb\nadd wave -r /*\nrun -all\n");
		const r = await tclCheck.run({ path: "wave.tcl" }, ctx);
		expect(r.ok).toBe(true);
		expect(r.text).toMatch(/^Not checkable here: wave\.tcl calls vsim \(line 1\), a Vivado or simulator command/);
	});
	it("blocks every escape: programs, network, other code, writes, other files, folders", async () => {
		const escapes: [string, string][] = [
			["exec", "exec cmd /c echo hi > pwned.txt\nexec sh -c {echo hi > pwned.txt}"],
			["write", "set f [open pwned.txt w]\nputs $f hi\nclose $f"],
			["append", "set f [open pwned.rpt a]\nputs $f hi\nclose $f"],
			["pipe", "set f [open {|cmd /c echo hi > pwned.txt} r]"],
			["other file", "set f [open check_secret.tcl r]\nputs [read $f]"],
			["socket", "socket example.com 80"],
			["source", "source ../secret.tcl"],
			["load", "load libc.so"],
			["file delete", "file delete -force check_secret.tcl"],
			["file mkdir", "file mkdir pwned"],
			["glob", "puts [glob *]"],
			["cd", "cd .."],
			["hidden", "interp invokehidden {} exec cmd /c echo hi > pwned.txt"],
			["child", "set c [interp create]\n$c eval {exec cmd /c echo hi > pwned.txt}"],
			["caught", "catch {exec cmd /c echo hi > pwned.txt}\nputs carried-on"],
		];
		await put("check_secret.tcl", "secret\n");
		for (const [name, script] of escapes) {
			await put("x.tcl", `${script}\n`);
			const r = await tclCheck.run({ path: "x.tcl" }, ctx);
			expect(r.ok, name).toBe(false);
			expect(r.text, name).toMatch(/not allowed in Tcl safe mode|Tcl error/);
			expect(r.text, name).not.toContain("secret\n");
			expect((await readdir(root)).sort(), name).toEqual(["check_secret.tcl", "x.tcl"]);
		}
		expect(await readFile(path.join(root, "check_secret.tcl"), "utf8")).toBe("secret\n");
	});
	it("stops a script that does not finish within the time limit", async () => {
		await put("loop.tcl", "puts spinning\nwhile 1 {}\n");
		const started = Date.now();
		const r = await runTclCheck(ctx, "loop.tcl", { seconds: 2 });
		expect(Date.now() - started).toBeLessThan(15_000);
		expect(r.ok).toBe(false);
		expect(r.text).toContain("stopped after 2 s");
	});
});

describe("RV6 tcl_check without running tclsh", () => {
	it("checks only .tcl files inside the project", async () => {
		await put("a.py", "print(1)\n");
		expect((await tclCheck.run({ path: "a.py" }, ctx)).text).toContain("tcl_check runs .tcl files only");
		expect((await tclCheck.run({ path: "missing.tcl" }, ctx)).ok).toBe(false);
	});
	it("says it is unavailable when tclsh is not installed", async () => {
		await put("t.tcl", "puts hi\n");
		const r = await tclCheck.run({ path: "t.tcl" }, { ...ctx, exec: async () => ({ code: null, stdout: "", stderr: "", timedOut: false, notFound: true }) });
		expect(r.ok).toBe(false);
		expect(r.text).toContain("tclsh is not installed on this machine");
	});
	it("is offered only when the setting is on", () => {
		const base = [readFileTool];
		expect(withTclCheck(base, false).map((s) => s.name)).toEqual(["read_file"]);
		expect(withTclCheck(base, undefined).map((s) => s.name)).toEqual(["read_file"]);
		expect(withTclCheck(base, true).map((s) => s.name)).toEqual(["read_file", "tcl_check"]);
		expect(withTclCheck(withTclCheck(base, true), true).filter((s) => s.name === "tcl_check")).toHaveLength(1);
	});
	it("names tcl_check after a .tcl edit only when it is on", () => {
		expect(editHints("check_timing.tcl", "", "puts hi\n", false, true)).toContain("Check the plain-Tcl part of check_timing.tcl with tcl_check path: check_timing.tcl (it runs in Tcl safe mode against a sample timing report).");
		expect(editHints("check_timing.tcl", "", "puts hi\n", true, true).join("\n")).toContain("tcl_check path: check_timing.tcl");
		expect(editHints("check_timing.tcl", "", "puts hi\n", false, false).join("\n")).not.toContain("tcl_check");
		expect(editHints("a.v", "", "module a; endmodule\n", false, true).join("\n")).not.toContain("tcl_check");
	});
	it("compares printed timing values with the sample", () => {
		expect(sampleMismatches("WNS=0.412 WHS=0.031\nTNS: 0.000 THS: 0")).toEqual([]);
		expect(sampleMismatches("WNS:  ps, WHS:  ps")).toEqual(["WNS no number", "WHS no number"]);
		expect(sampleMismatches("WNS: NA\nWHS: NA")).toEqual(["WNS no number", "WHS no number"]);
		expect(sampleMismatches("WNS(ns) 0.412 WHS(ns) 0.054")).toEqual(["WHS 0.054"]);
		expect(sampleMismatches("Timing constraints are met.")).toEqual([]);
	});
	it("ships a sample report in Vivado's Design Timing Summary layout", () => {
		expect(SAMPLE_TIMING_REPORT).toMatch(/WNS\(ns\)\s+TNS\(ns\)/);
		expect(SAMPLE_TIMING_REPORT).toContain("All user specified timing constraints are met.");
	});
});

describe("RV6 tcl_check in the turn verdict", () => {
	const edit: SessionEvent[] = [
		{ type: "step", id: "e1", tool: "edit_text", target: "check_timing.tcl", status: "ok", thinking: "", call: "", result: "Edited check_timing.tcl" },
		{ type: "proposal", id: "e1", path: "check_timing.tcl", isNew: false, diff: [{ kind: "add", text: "puts $wns", line: 3 }], state: "accepted" },
	];
	const check = (result: string, ok = true): SessionEvent => ({ type: "step", id: "k1", tool: "tcl_check", target: "check_timing.tcl", status: ok ? "ok" : "error", thinking: "", call: "path: check_timing.tcl", result });
	const walk = (events: SessionEvent[]) => buildWalkthrough({ id: "w", events, modelCalls: 0, seconds: 0 });
	const verdict = (events: SessionEvent[]) => walk(events)?.verdict?.state;
	it("a run that executed is a check, passed or failed, in both languages; a pass is partial, never timing", () => {
		expect(verdict(edit)).toBe("not-run");
		// A sample-report run covers the plain-Tcl part only: a passed command, never timing, and not a full verification.
		const passed = walk([...edit, check("Ran check_timing.tcl in Tcl safe mode against a sample timing report (exit code 0). This checks the plain-Tcl part only, not a Vivado run.")]);
		expect(passed?.verdict).toMatchObject({ state: "incomplete", passed: ["command"], remaining: [] });
		expect(passed?.evidence?.checks.map((c) => [c.kind, c.status])).toEqual([["command", "pass"]]);
		expect(walk([...edit, check("check_timing.tcl を Tcl のセーフモードでサンプルのタイミングレポートに対して実行しました（終了コード 0）。")])?.verdict?.passed).toEqual(["command"]);
		expect(verdict([...edit, check("check_timing.tcl stopped with a Tcl error at line 2: boom", false)])).toBe("failed");
		expect(verdict([...edit, check("check_timing.tcl ran (exit code 0), but its output does not match the sample report: WNS printed no number.", false)])).toBe("failed");
		expect(verdict([...edit, check("check_timing.tcl は実行できました（終了コード 0）が、出力がサンプルレポートと合いません（does not match the sample report）: WNS に数値がありません。", false)])).toBe("failed");
	});
	it("recognises a run on a path with spaces", () => {
		expect(tclCheckRan("my scripts/check timing.tcl stopped with a Tcl error at line 3: boom")).toBe(true);
		expect(tclCheckRan("my scripts/check timing.tcl は 3 行目で Tcl エラー（Tcl error）で止まりました: boom")).toBe(true);
		expect(tclCheckRan("Not checkable here: my scripts/check timing.tcl calls open_run (line 1), a Vivado or simulator command")).toBe(false);
	});
	it("not checkable here and unavailable are not checks", () => {
		expect(verdict([...edit, check("Not checkable here: check_timing.tcl calls open_run (line 1), a Vivado or simulator command that exists only inside that tool.")])).toBe("not-run");
		expect(verdict([...edit, check("ここでは確認できません: check_timing.tcl は open_run（1 行目）を呼んでいます。")])).toBe("not-run");
		expect(verdict([...edit, check("tcl_check is unavailable: tclsh is not installed on this machine.", false)])).toBe("not-run");
	});
	it("with the switch on, a .tcl edit has a check available (RV1c)", () => {
		expect(noAvailableCheck(["check_timing.tcl"], 0)).toBe(true);
		expect(noAvailableCheck(["check_timing.tcl"], 0, undefined, true)).toBe(false);
		expect(noAvailableCheck(["tool.py"], 0, undefined, true)).toBe(true);
	});
});

describe("RV6 tcl_check in a session", () => {
	const call = (name: string, args: Record<string, string>, body?: string) => `@tool ${name}\n${Object.entries(args).map(([k, v]) => `${k}: ${v}`).join("\n")}${body === undefined ? "" : `\n---\n${body}`}\n@end`;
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
	const agentDir = path.resolve(import.meta.dirname, "../agents/fpga");
	async function run(tclCheckOn: boolean | undefined, replies: string[], ja = false) {
		const model = fakeModel(replies);
		const session = await createSession({
			id: "rv6", agentDir, workspace: root, server: { baseUrl: "http://fake/v1", model: "fake" }, commands: { compile: [], simulate: [] },
			runsDir: `${root}-runs`, askFirst: false, exec: realExec, fetchFn: model.fetchFn,
			...(tclCheckOn === undefined ? {} : { tclCheck: tclCheckOn }), ...(ja ? { responseLanguage: "ja" as const } : {}),
		});
		const done = idleAfterWork(session);
		session.send(ja ? "check_timing.tcl を直して確認してください。" : "Fix check_timing.tcl and check it.");
		await done;
		return { model, session };
	}
	it("offers tcl_check only when the setting is on", async () => {
		for (const on of [undefined, false, true]) {
			const { model } = await run(on, ["Nothing to do."]);
			const system = model.requests[0]!.messages.find((m) => m.role === "system")!.content;
			expect(system.includes("@tool tcl_check") || /\btcl_check\b/.test(system), String(on)).toBe(on === true);
		}
	}, 60_000);
	it.skipIf(!hasTclsh)("runs the edited script and returns its output to the model, in English and Japanese", async () => {
		for (const ja of [false, true]) {
			const { model } = await run(true, [call("write_file", { path: "check_timing.tcl" }, PARSER), call("tcl_check", { path: "check_timing.tcl" }), "WNS and WHS print from the sample report."], ja);
			const results = model.requests.flatMap((r) => r.messages).filter((m) => m.role === "user").map((m) => m.content);
			expect(results.some((t) => t.includes("tcl_check path: check_timing.tcl")), "hint").toBe(true);
			expect(results.some((t) => t.includes("WNS=0.412 WHS=0.031")), "output").toBe(true);
			expect(results.some((t) => t.includes(ja ? "Tcl のセーフモードでサンプルのタイミングレポートに対して実行しました" : "in Tcl safe mode against a sample timing report (exit code 0)")), "lead").toBe(true);
		}
	}, 90_000);
});
