import { describe, expect, it } from "vitest";
import { factoryTextJa } from "../src/factory/text-ja.ts";

// UI check 2026-12-21: in the Japanese edition the Factory plan card and result details were English. Harness
// sentences are translated; paths, module names, check ids, diffs and tool output stay verbatim.
const plan = [
	"Project: C:\\work\\ja",
	"Vivado project: hw/vivado/fifo_demo_prj/fifo_demo_prj.xpr (part xcku5p-ffvb676-2-e)",
	"Target: stream_top in hw/rtl/stream_top.sv",
	"May change: hw/rtl/stream_top.sv",
	"Checks: regression — The project's own bench tb_stream_top on the unmodified copy and after each change. acceptance — An independent bench at factory/tests/acceptance_tb.sv, written by a separate test worker for the requested change.",
	"Limit: Simulation uses Icarus Verilog. Synthesis, implementation and timing are not run by this task.",
	"Limit: Ruled out by the request: synthesis. The build check refuses those stages and fails if Vivado writes a bitstream it was not approved to write.",
	"Limit: Changing sync_fifo affects every instance: stream_top.u_fifo, stream_top.u_fifo_b.",
	"Stops after: Change sync_fifo (implement).",
	"Not run: testbench, regression, acceptance, review.",
	"The result is not verified and is not offered for apply. Continuing later runs the rest on the same candidate.",
	"The open project is not changed. Verified results are published as a separate candidate snapshot.",
].join("\n");

const result = [
	"Stopped after Change sync_fifo (implement) as requested. Not run yet: testbench, regression.",
	"First failure (Check the requested change):",
	"C:\\runs\\candidate\\factory\\tests\\acceptance_tb.sv:38: syntax error",
	"FAIL: BENCH INVALID: compilation failed for acceptance_tb",
	"Not verified: the required checks did not all pass on the final revision.",
	"Candidate: C:\\runs\\x\\candidate",
	"Changed files:",
	"- modified hw/rtl/stream_top.sv (+1 -1)",
	"-\tsync_fifo #(.WIDTH(8), .DEPTH(16)) u_fifo (",
	"+\tsync_fifo #(.WIDTH(8), .DEPTH(32)) u_fifo (",
	"Not applied to the open project. Applying the change needs the user's approval.",
].join("\n");

describe("Japanese Factory text", () => {
	it("translates the plan card and keeps every name and path verbatim", () => {
		const ja = factoryTextJa(plan).split("\n");
		expect(ja).toEqual([
			"プロジェクト: C:\\work\\ja",
			"Vivado プロジェクト: hw/vivado/fifo_demo_prj/fifo_demo_prj.xpr（パーツ xcku5p-ffvb676-2-e）",
			"対象: hw/rtl/stream_top.sv の stream_top",
			"変更してよいファイル: hw/rtl/stream_top.sv",
			"チェック: regression — プロジェクト自身のベンチ tb_stream_top を、変更前のコピーと各変更の後に実行します。 acceptance — 要求された変更に対して別のテストワーカーが書く、factory/tests/acceptance_tb.sv の独立したベンチ。",
			"制限: シミュレーションには Icarus Verilog を使います。このタスクでは合成、インプリメンテーション、タイミング確認は実行しません。",
			"制限: 依頼により除外: 合成。ビルドチェックはそれらの段階を拒否し、承認されていないビットストリームを Vivado が書き出した場合は失敗します。",
			"制限: sync_fifo を変更すると、すべてのインスタンスに影響します: stream_top.u_fifo, stream_top.u_fifo_b。",
			"停止位置: Change sync_fifo（implement）の後。",
			"実行しないステップ: testbench, regression, acceptance, review。",
			"結果は検証されず、適用も提案されません。後で続行すると、同じ候補で残りを実行します。",
			"開いているプロジェクトは変更しません。検証済みの結果は別の候補スナップショットとして公開します。",
		]);
	});

	it("translates the result labels and leaves tool output and diffs unchanged", () => {
		const ja = factoryTextJa(result).split("\n");
		expect(ja).toEqual([
			"依頼どおり Change sync_fifo（implement）の後で停止しました。まだ実行していないステップ: testbench, regression。",
			"最初の失敗（Check the requested change）:",
			"C:\\runs\\candidate\\factory\\tests\\acceptance_tb.sv:38: syntax error",
			"FAIL: BENCH INVALID: compilation failed for acceptance_tb",
			"未検証: 最終リビジョンで必須チェックがすべては合格しませんでした。",
			"候補: C:\\runs\\x\\candidate",
			"変更されたファイル:",
			"- 変更 hw/rtl/stream_top.sv (+1 -1)",
			"-\tsync_fifo #(.WIDTH(8), .DEPTH(16)) u_fifo (",
			"+\tsync_fifo #(.WIDTH(8), .DEPTH(32)) u_fifo (",
			"開いているプロジェクトには適用していません。変更を適用するにはユーザーの承認が必要です。",
		]);
	});

	it("keeps an unknown sentence in English instead of guessing", () => {
		expect(factoryTextJa("Limit: Something new the harness says.")).toBe("制限: Something new the harness says.");
	});
});
