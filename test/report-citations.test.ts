// Live RFSoC board report checks (qwen3-8b, 2026-12-21): a written report may cite path and line only from this turn's reads,
// search hits or the user's own excerpts, and may not call a workspace file missing when it exists.
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { reportCitationProblems } from "../src/report-citations.ts";

type Step = Parameters<typeof reportCitationProblems>[0]["steps"][number];
let n = 0;
const step = (tool: string, target: string, status: string, result: string): Step => ({ type: "step", id: `s${++n}`, tool, target, status, thinking: "", call: "", result } as Step);
const ws = fs.mkdtempSync(path.join(os.tmpdir(), "cite-"));
fs.mkdirSync(path.join(ws, "boards/rfsoc/base"), { recursive: true });
for (const f of ["README.md", "ip_before.rpt", "boards/rfsoc/base/base.py", "boards/rfsoc/base/base.tcl"]) fs.writeFileSync(path.join(ws, f), "x\n");
afterAll(() => fs.rmSync(ws, { recursive: true, force: true }));

const BASE_PY = step("read_file", "boards/rfsoc/base/base.py", "ok", "boards/rfsoc/base/base.py, lines 1-138 of 138\n 26| class BaseOverlay(pynq.Overlay):");
const README_MISS = step("read_file", "boards/rfsoc/base/README.md", "error", "File not found: boards/rfsoc/base/README.md. Similar files: README.md");
const TCL_HITS = step("search_code", "boards/rfsoc/base/base.tcl", "ok", "boards/rfsoc/base/base.tcl:1495: connect_bd_intf_net -intf_net rfdc_m20_axis\nboards/rfsoc/base/base.tcl:1496: connect_bd_intf_net -intf_net rfdc_m30_axis");
const check = (content: string, steps: Step[], prompt = "", file = "REPORT.md") => reportCitationProblems({ path: file, content, steps, prompt, workspace: ws });

describe("report citations", () => {
	it("REPORT.md (live): line ranges cited with no read are refused", () => {
		const report = "## Cited Paths\n- README.md lines 1-8: Provides an overview.\n- ip_before.rpt lines 10-15: IP.\n- boards/rfsoc/base/base.py lines 24-35: Defines the class.\n- boards/rfsoc/base/base.tcl lines 1494-1504: connections.\n";
		const problems = check(report, []);
		expect(problems.map((p) => p.cite)).toEqual(["README.md lines 1-8", "ip_before.rpt lines 10-15", "boards/rfsoc/base/base.py lines 24-35", "boards/rfsoc/base/base.tcl lines 1494-1504"]);
	});

	it("a read that covers the lines, a search hit on the line, or the user's excerpt supports a citation", () => {
		expect(check("`base.py:26` defines BaseOverlay. See boards/rfsoc/base/base.py lines 24-35.", [BASE_PY])).toEqual([]);
		expect(check("boards/rfsoc/base/base.tcl:1495-1496 maps m20 and m30.", [TCL_HITS])).toEqual([]);
		expect(check("README.md lines 3-5: the base design.", [], "Use these excerpts. README.md lines 3-5: RFSoC-PYNQ base design.")).toEqual([]);
	});

	it("a read of other lines or a failed read does not support a citation", () => {
		const partial = step("read_file", "boards/rfsoc/base/base.py", "ok", "boards/rfsoc/base/base.py, lines 1-20 of 138\n 1| #");
		expect(check("boards/rfsoc/base/base.py:26 defines the class.", [partial]).map((p) => p.cite)).toEqual(["boards/rfsoc/base/base.py:26"]);
		expect(check("README.md lines 1-10 give the purpose.", [README_MISS]).map((p) => p.cite)).toEqual(["README.md lines 1-10"]);
	});

	it("PROJECT_REVIEW.md (live): calling an existing workspace file missing is refused", () => {
		const report = "## Unverified Items\n- **README.md**: The file `README.md` is missing.\n- **ip_before.rpt**: The file `ip_before.rpt` is not found.\n";
		const problems = check(report, [README_MISS]);
		expect(problems.map((p) => p.cite)).toEqual(["README.md", "ip_before.rpt"]);
		expect(problems[0]!.reason).toMatch(/exists/);
		// A file that really is absent may be reported missing.
		expect(check("The file `docs/missing.md` was not found.", [])).toEqual([]);
	});

	it("only documents are checked, and paths in code fences are quoted text", () => {
		expect(check("// README.md lines 1-8", [], "", "src/a.ts")).toEqual([]);
		expect(check("```\nREADME.md lines 1-8\n```\n", [])).toEqual([]);
	});

	it("Japanese reports are checked the same way", () => {
		expect(check("README.md の 1-8 行目に概要があります。", []).map((p) => p.cite)).toEqual(["README.md の 1-8 行目"]);
		expect(check("`README.md` が見つかりません。", []).map((p) => p.cite)).toEqual(["README.md"]);
		expect(check("boards/rfsoc/base/base.py:26 に BaseOverlay があります。", [BASE_PY])).toEqual([]);
	});
});
