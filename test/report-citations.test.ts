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

	it.each([
		["en", "First use read_file on these exact workspace-relative paths: README.md lines 1-8, ip_before.rpt lines 10-15.", "Use these excerpts. README.md lines 1-8: the base design. ip_before.rpt lines 10-15: 94 IP."],
		["ja", "まず README.md の 1-8 行目と ip_before.rpt の 10-15 行目を読んでください。", "次の抜粋を使ってください。README.md の 1-8 行目: ベースデザイン。ip_before.rpt の 10-15 行目: 94 IP。"],
	])("[%s] a request to read lines is not an excerpt of them (Codex REPORT.md)", (_lang, readRequest, excerpts) => {
		const report = "- README.md lines 1-8: overview.\n- ip_before.rpt lines 10-15: IP count.\n";
		expect(check(report, [], readRequest).map((p) => p.cite)).toEqual(["README.md lines 1-8", "ip_before.rpt lines 10-15"]);
		expect(check(report, [], excerpts)).toEqual([]);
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

	it("a statement about a file needs that file read, searched or mapped this turn (live reruns wrote with no reads)", () => {
		const prompt = "Write PROJECT_REVIEW.md. First read README.md lines 1-10. Use search_code in boards/rfsoc/base/base.tcl; check boards/rfsoc/base/base.py for the overlay class.";
		// Branch rerun fix-2: no step at all, then facts about base.py.
		const fix2 = "## Python Entry Point\nThe Python entry point for the project is located in the file `boards/rfsoc/base/base.py`. This file contains the `Overlay` class.\n";
		expect(check(fix2, [], prompt).map((p) => p.cite)).toEqual(["boards/rfsoc/base/base.py"]);
		// The same statement after reading the file, or searching it, is fine.
		expect(check(fix2, [BASE_PY], prompt)).toEqual([]);
		expect(check(fix2, [step("search_code", "boards/rfsoc/base", "ok", "boards/rfsoc/base/base.py:26: class BaseOverlay(pynq.Overlay):")], prompt)).toEqual([]);
		// Listing an unread file as unverified is honest.
		expect(check("## Unverified Items\n- `boards/rfsoc/base/base.tcl`: not read, so the block design is unverified.\n", [], prompt)).toEqual([]);
		// A bare name resolves through the request's own paths.
		expect(check("The `base.py` file contains the overlay class.", [], prompt).map((p) => p.cite)).toEqual(["boards/rfsoc/base/base.py"]);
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
