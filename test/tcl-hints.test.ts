import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { editHints } from "../src/tools/edit_hints.ts";

// t09 (every graded round): patterns that cannot match a Vivado timing summary, so WNS and WHS printed empty.
const SCRIPT = (body: string) => `set fd [open ./base/base.runs/impl_1/base_wrapper_timing_summary_routed.rpt r]\nwhile { [gets $fd line] >= 0 } {\n    if [string match {All user specified timing constraints are met.} $line] { set timing_met 1 }\n${body}\n}\nputs "WNS: $wns"\n`;

describe("Tcl timing report hints", () => {
	it("names an exact single-term match and a regexp written as a glob, and gives the table layout (EN and JA)", () => {
		const exact = editHints("check_timing.tcl", undefined, SCRIPT("    if [string match {WNS} $line] { set wns [lindex $line 1] }"));
		expect(exact[0]).toBe('Line 4: string match {WNS} is true only for a line that is exactly "WNS". Use a * glob (string match {*WNS*}) or regexp.');
		expect(exact.at(-1)).toContain("WNS is the 1st number, WHS the 5th");
		expect(exact.at(-1)).toContain("print NA when a value is missing");
		const glob = editHints("check_timing.tcl", undefined, SCRIPT("    if [string match {WNS.*:.*} $line] { set wns $line }"));
		expect(glob[0]).toContain("is a glob, where .* means a literal dot then anything");
		const ja = editHints("check_timing.tcl", undefined, SCRIPT("    if [string match {WNS} $line] { set wns [lindex $line 1] }"), true);
		expect(ja[0]).toBe('4 行目: string match {WNS} は行全体がちょうど "WNS" のときだけ真になります。* を使う (string match {*WNS*}) か regexp を使ってください。');
		expect(ja.at(-1)).toContain("WNS は 1 番目、WHS は 5 番目");
	});
	it("leaves unrelated matches, the original sentence match, layout-aware scripts and other Tcl alone", () => {
		// Codex review: WNS elsewhere in the script does not make an unrelated exact match a report pattern.
		const unrelated = editHints("check_timing.tcl", undefined, SCRIPT("    if [string match {PASS} $status] { incr ok }\n    if [string match {*.*} $name] { incr files }\n    if {[regexp {^\\s*WNS\\(ns\\)} $line]} { set header 1 }"));
		expect(unrelated).toEqual([]);
		expect(editHints("check_timing.tcl", undefined, SCRIPT("    if {[regexp {^\\s*WNS\\(ns\\)} $line]} { set header 1 }"))).toEqual([]);
		expect(editHints("build.tcl", undefined, "open_project p.xpr\nlaunch_runs impl_1\n")).toEqual([]);
		expect(editHints("check_timing.tcl", undefined, SCRIPT("").replace("puts \"WNS: $wns\"\n", "puts \"Timing constraints are met.\"\n"))).toEqual([]);
	});

	// The layout the hint states, run with tclsh on the repository's own reports (not the benchmark judge's): the
	// skill's recipe extracts signed values and NA; the failing-round glob extracts nothing.
	const tclsh = spawnSync("tclsh", [], { input: "puts ok", encoding: "utf8" }).stdout?.trim() === "ok";
	const run = (script: string, report: string) => {
		const dir = mkdtempSync(path.join(os.tmpdir(), "tcl-hint-"));
		try {
			writeFileSync(path.join(dir, "parse.tcl"), script);
			return spawnSync("tclsh", [path.join(dir, "parse.tcl"), path.resolve("test/fixtures/vivado-loop", report)], { encoding: "utf8" }).stdout.trim();
		} finally { rmSync(dir, { recursive: true, force: true }); }
	};
	const RECIPE = `set fd [open [lindex $argv 0] r]\nset wns NA; set whs NA; set header 0\nwhile {[gets $fd line] >= 0} {\n  if {$header == 0 && [string match {WNS(ns)*} [string trim $line]]} { set header 1; continue }\n  if {$header == 1} { if {[regexp {^[-\\s]+$} $line]} continue; set v [regexp -all -inline {\\S+} $line]; set wns [lindex $v 0]; set whs [lindex $v 4]; break }\n}\nputs "WNS=$wns WHS=$whs"\n`;
	const FAILED_ROUND = `set fd [open [lindex $argv 0] r]\nset wns ""; set whs ""\nwhile {[gets $fd line] >= 0} {\n  if [string match {WNS.*:.*} $line] { set wns $line }\n  if [string match {WHS.*:.*} $line] { set whs $line }\n}\nputs "WNS=$wns WHS=$whs"\n`;
	it.skipIf(!tclsh)("the stated layout extracts met, signed failing and NA values; the glob extracts none", () => {
		expect(run(RECIPE, "met-timing.rpt")).toBe("WNS=0.020 WHS=0.060");
		expect(run(RECIPE, "depth-timing.rpt")).toBe("WNS=-0.216 WHS=0.049");
		expect(run(RECIPE, "noclock-timing.rpt")).toBe("WNS=NA WHS=NA");
		expect(run(FAILED_ROUND, "depth-timing.rpt")).toBe("WNS= WHS=");
		// Skipping every line that starts with - also skips a negative values row: the hint says to skip only dash lines.
		expect(run(RECIPE.replace("[regexp {^[-\\s]+$} $line]", "[string match {-*} [string trim $line]]"), "depth-timing.rpt")).toBe("WNS= WHS=");
		expect(editHints("check_timing.tcl", undefined, FAILED_ROUND).at(-1)).toContain("skip only a line of dashes and spaces");
		expect(editHints("check_timing.tcl", undefined, FAILED_ROUND)[0]).toContain("is a glob");
		expect(editHints("check_timing.tcl", undefined, RECIPE)).toEqual([]);
	});
	// RV1a: the hint once showed {^[-s]+$} (a JavaScript "\s" escape lost the backslash) and the model copied it. Take
	// the regexp from the text the model is shown, in both languages, and count with tclsh the lines it matches.
	it.skipIf(!tclsh)("the regexp shown in the hint (EN and JA) matches every dash line of a met report", () => {
		const report = path.resolve("test/fixtures/autonomous/vivado-good/timing_summary.rpt");
		const dashLines = readFileSync(report, "utf8").split(/\r?\n/).filter((l) => /^[- ]*-[- ]*$/.test(l)).length;
		expect(dashLines).toBe(42);
		for (const ja of [false, true]) {
			const shown = /regexp \{([^}]*)\}/.exec(editHints("check_timing.tcl", undefined, FAILED_ROUND, ja).at(-1)!)![1];
			const count = `set fd [open [lindex $argv 0] r]; set n 0\nwhile {[gets $fd line] >= 0} { if {[regexp {${shown}} $line]} { incr n } }\nputs $n\n`;
			expect(run(count, report), `${ja ? "JA" : "EN"} hint regexp {${shown}}`).toBe(String(dashLines));
		}
	});
});
