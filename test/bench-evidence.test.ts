// REL3-A6 K2 (Codex 21:40 supplemental): each bench claim is checked against this turn's relevant, current evidence
// and its actual outcome. Missing evidence and contradicting evidence are told apart; filenames survive withholding.
import { describe, expect, it } from "vitest";
import { checkBenchClaims, withholdBenchClaims } from "../src/bench-evidence.ts";

type Step = Parameters<typeof checkBenchClaims>[1][number];
let n = 0;
const step = (tool: string, target: string, extra: Partial<Step> = {}): Step => ({ type: "step", id: `s${++n}`, tool, target, status: "ok", thinking: "", call: "", result: "", ...extra } as Step);
const RTL = step("read_file", "hw/rtl/sync_fifo.sv", { result: "1: module sync_fifo #(parameter DEPTH = 16) (input logic clk);\n2: assign full = (wr_ptr - rd_ptr) >= DEPTH - 1;\n3: endmodule" });
const FIFO_TB = step("read_file", "hw/tb/tb_sync_fifo_scoreboard.sv", { result: "1: module tb_sync_fifo_scoreboard;\n2: sync_fifo #(.DEPTH(16)) dut (.*);\n24: if (full !== (q.size() == DEPTH)) $fatal(1, \"FAIL\");" });
const UART_TB = step("read_file", "hw/tb/tb_uart.sv", { result: "1: module tb_uart;\n2: uart_tx dut (.*);\n3: endmodule" });
const simPassed = () => step("run_sim", "tb_sync_fifo_scoreboard", { simOutcome: { status: "passed", checks: 3 } });
const simFailed = () => step("run_sim", "tb_sync_fifo_scoreboard", { simOutcome: { status: "failed", checks: 1 } });
const verdicts = (answer: string, steps: Step[]) => checkBenchClaims(answer, steps).map((c) => c.verdict);

describe("K2 per-claim bench evidence", () => {
	it.each([
		["en", "The testbench tb_fifo.sv passed."],
		["ja", "テストベンチ tb_fifo.sv は合格しました。"],
	])("[%s] a filename does not split the claim, and a read alone cannot show a pass", (_lang, claim) => {
		const claims = checkBenchClaims(claim, [RTL, step("read_file", "hw/tb/tb_fifo.sv", { result: "1: module tb_fifo; sync_fifo dut(); endmodule" })]);
		expect(claims.map((c) => c.sentence)).toEqual([claim]);
		expect(claims[0]!.verdict).toBe("missing");
	});

	it.each([
		["en", "The scoreboard fails with this design.", "The scoreboard passes with this design."],
		["ja", "このデザインではスコアボードが失敗します。", "このデザインでスコアボードは合格します。"],
	])("[%s] a run's actual outcome decides: the opposite claim is contradicted, the same one supported", (_lang, fails, passes) => {
		expect(verdicts(fails, [RTL, simPassed()])).toEqual(["contradicted"]);
		expect(verdicts(passes, [RTL, simPassed()])).toEqual(["supported"]);
		expect(verdicts(passes, [RTL, simFailed()])).toEqual(["contradicted"]);
		expect(verdicts(fails, [RTL, simFailed()])).toEqual(["supported"]);
	});

	it.each([
		["en", "The scoreboard passes with this design."],
		["ja", "このデザインでスコアボードは合格します。"],
	])("[%s] an RTL edit after the run makes that run stale", (_lang, passes) => {
		expect(verdicts(passes, [RTL, simPassed(), step("replace_lines", "hw/rtl/sync_fifo.sv")])).toEqual(["missing"]);
		expect(verdicts(passes, [RTL, step("replace_lines", "hw/rtl/sync_fifo.sv"), simPassed()])).toEqual(["supported"]);
	});

	it.each([
		["en", "The testbench expects full only when 16 words are stored."],
		["ja", "テストベンチは 16 語が格納されたときだけ full を期待しています。"],
	])("[%s] only a bench of the design in question supports an expectation", (_lang, expects) => {
		expect(verdicts(expects, [RTL, UART_TB])).toEqual(["missing"]);
		expect(verdicts(expects, [RTL, FIFO_TB])).toEqual(["supported"]);
		// A bench edited after it was read is not current evidence.
		expect(verdicts(expects, [RTL, FIFO_TB, step("write_file", "hw/tb/tb_sync_fifo_scoreboard.sv")])).toEqual(["missing"]);
	});

	it.each([
		["en", "I haven't read the testbench, but it expects 15 words.", "I haven't read the testbench, so what it expects is unknown."],
		["ja", "テストベンチは読んでいませんが、15 語を期待しています。", "テストベンチは読んでいないので、その期待は不明です。"],
	])("[%s] uncertainty in one clause does not excuse an assertion in another", (_lang, mixed, honest) => {
		expect(verdicts(mixed, [RTL])).toEqual(["missing"]);
		expect(verdicts(honest, [RTL])).toEqual([]);
	});

	it.each([
		["en", [
			// Live RFSoC board overview, qwen3-8b, 2026-12-21: these sentences made the guard replace a grounded overview.
			"There is no mention of testbenches or simulation scripts in the current inspection, which are crucial for verifying the design.",
			"Further inspection of the IP core source files and testbenches would be needed to fully understand the design's functionality and integration.",
			"I cannot confirm what a testbench expects or shows without reading or running it.",
			"No testbench was found in the files inspected.",
			// The same A/B, later runs: paraphrases of the same honest point.
			"- **Testbenches and Verification**: The presence and details of testbenches for verification are not evident from the current inspection.",
			"Further inspection of the Verilog/VHDL files and testbenches would be necessary to fully understand the system's functionality and integration.",
			"- **Testbenches and Simulation Scripts**: No testbench files were identified, so the simulation and verification setup is not clear.",
		], "The testbench has no check for overflow, so it passes."],
		["ja", [
			"今回の調査ではテストベンチやシミュレーションスクリプトの記述は見当たりません。",
			"機能を理解するには IP のソースとテストベンチをさらに調べる必要があります。",
			"テストベンチの期待は確認できません。",
		], "テストベンチにはオーバーフローのチェックがないので合格します。"],
	])("[%s] saying no bench was seen or that one still needs reading is not a bench claim", (_lang, honest, claim) => {
		for (const sentence of honest) expect(verdicts(sentence, [RTL])).toEqual([]);
		expect(verdicts(claim, [RTL])).toEqual(["missing"]);
	});

	it.each([
		["en", [
			// Live RFSoC-PYNQ root overviews, 2026-12-21: a heading, a file named as a bench, or a list is not a claim.
			"**Testbench Files**:",
			"- **Testbenches and Verification**:",
			"- `address_remap_v1_0_tb.sv`: This is a SystemVerilog testbench for the address remapping module.",
			"The project is centered around an address remapping module for the RFSoC board, with supporting files for block design, testbenches, and metadata.",
			"- These include C files for self-testing and configuration of the IO Switch IP, indicating that there are testbenches or self-test routines for this module.",
			"It includes the IP core implementation, testbench for simulation, hardware test scripts, and block design files for integration.",
			"- **Testbench Details:** While the testbench file is present, the exact test cases and expected results are not detailed in the provided information.",
			"However, detailed information about the block design, constraints, simulation files, and testbenches is not available, and further investigation is needed to fully understand the project's functionality and configuration.",
		]],
		["ja", [
			"**テストベンチ**:",
			"`tb_fifo.sv` は SystemVerilog のテストベンチです。",
			"IP の実装、シミュレーション用のテストベンチ、ブロックデザインのファイルが含まれています。",
		]],
	])("[%s] naming, listing or heading a bench says nothing about what it expects or shows", (_lang, honest) => {
		for (const sentence of honest) expect(verdicts(sentence, [RTL])).toEqual([]);
	});

	it.each([
		["en", [
			"The testbench drives wr_en high for 16 cycles.",
			"The scoreboard checks full against the queue size.",
			"The bench applies a reset, then writes 16 words.",
			"In tb_fifo.sv the self-checking bench compares every read with the model.",
			"The testbench waits for done before it samples the output.",
		]],
		["ja", [
			"テストベンチは wr_en を 16 サイクル駆動します。",
			"スコアボードは full をキューの大きさとチェックします。",
			"ベンチはリセットを与えてから 16 語を書き込みます。",
		]],
	])("[%s] what a bench does is still a claim without evidence", (_lang, claims) => {
		for (const sentence of claims) expect(verdicts(sentence, [RTL])).toEqual(["missing"]);
	});

	it("withholding keeps grounded sentences and their filenames, and says whether evidence was missing or contrary", () => {
		const answer = "Line 2 of hw/rtl/sync_fifo.sv compares against DEPTH - 1. The testbench tb_fifo.sv passed.";
		const claims = checkBenchClaims(answer, [RTL]);
		const en = withholdBenchClaims(answer, claims, false);
		expect(en).toContain("Line 2 of hw/rtl/sync_fifo.sv compares against DEPTH - 1.");
		expect(en).not.toContain("tb_fifo.sv passed");
		expect(en).toMatch(/no bench was read or run/);
		const contrary = checkBenchClaims("The scoreboard fails with this design.", [RTL, simPassed()]);
		expect(withholdBenchClaims("The scoreboard fails with this design.", contrary, false)).toMatch(/contradicts this turn's simulation result/);
		expect(withholdBenchClaims("The scoreboard fails with this design.", contrary, true)).toMatch(/このターンのシミュレーション結果と矛盾/);
		expect(withholdBenchClaims(answer, claims, true)).toMatch(/未確認/);
	});
});
