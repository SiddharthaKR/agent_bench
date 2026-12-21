// Live RFSoC board ILA turns (qwen3-8b, 2026-12-21): a Vivado result is claimed only after a Vivado run in this turn.
import { describe, expect, it } from "vitest";
import { checkVivadoClaims, withholdVivadoClaims } from "../src/vivado-claims.ts";

type Step = Parameters<typeof checkVivadoClaims>[1][number];
let n = 0;
const step = (tool: string, target: string, extra: Partial<Step> = {}): Step => ({ type: "step", id: `s${++n}`, tool, target, status: "ok", thinking: "", call: "", result: "", ...extra } as Step);
const WROTE = step("write_file", "boards/rfsoc/base/add_ila.tcl");
const claimsOf = (answer: string, steps: Step[] = [WROTE]) => checkVivadoClaims(answer, steps).map((c) => c.sentence);

describe("Vivado result claims", () => {
	it.each([
		["en", [
			"The ILA IP has been successfully added to the block design with the specified configuration.",
			"The block design has been validated and saved.",
			"The block design is validated and saved.",
			"Synthesis completed and timing is met.",
			"The design has been synthesized and implemented.",
			"The base design was validated without errors.",
		]],
		["ja", [
			"ILA をブロックデザインに追加しました。",
			"ブロックデザインは検証され保存されました。",
			"合成が完了しました。タイミングを満たしました。",
		]],
	])("[%s] the live answers after only writing Tcl are claims", (_lang, sentences) => {
		for (const sentence of sentences) expect(claimsOf(sentence).length).toBeGreaterThan(0);
	});

	it.each([
		["en", [
			"The script adds an ILA, then validates and saves the block design when you source it in Vivado.",
			"Run vivado -mode batch -source add_ila.tcl to add it to the block design.",
			"The ILA has not been added yet; source the script to add it.",
			"The file boards/rfsoc/base/add_ila.tcl has been created with 9 lines.",
			"The line in add_ila.tcl has been updated to include CONFIG.C_MONITOR_TYPE {Native}.",
			"Once you run it, the block design will be validated and saved.",
			// Live branch reruns, 2026-12-21: structure and a report file are not Vivado results.
			"- **Top Module**: The top module of the design is not specified, so it's unclear how all the IP cores are connected at the top level.",
			"The `PROJECT_REVIEW.md` file has been successfully created and contains a comprehensive overview of the RFSoC board base design.",
			"The IP cores are connected through AXI interconnects in base.tcl.",
			"The radio data path in the design is implemented using the `usp_rf_data_converter` and `axi_dma` IP cores.",
			"The block design was built with 9 AXI DMA cores.",
		]],
		["ja", [
			"このスクリプトを Vivado で実行すると ILA がブロックデザインに追加されます。",
			"add_ila.tcl を作成しました。まだ実行していません。",
			"PROJECT_REVIEW.md を作成し、ベースデザインの概要をまとめました。",
		]],
	])("[%s] describing a script or a run to come is not a claim", (_lang, sentences) => {
		for (const sentence of sentences) expect(claimsOf(sentence)).toEqual([]);
	});

	it("a successful Vivado run after the last edit supports a claim; one before the edit does not", () => {
		const claim = "The block design has been validated and saved.";
		const run = () => step("run_shell", "", { call: "@tool run_shell\ncommand: vivado -mode batch -source add_ila.tcl\n@end" });
		expect(checkVivadoClaims(claim, [WROTE, run()])[0]!.supported).toBe(true);
		expect(checkVivadoClaims(claim, [run(), WROTE])[0]!.supported).toBe(false);
		expect(checkVivadoClaims(claim, [WROTE, step("vivado_build", "top")])[0]!.supported).toBe(true);
		expect(checkVivadoClaims(claim, [WROTE, step("run_shell", "", { call: "command: echo ok" })])[0]!.supported).toBe(false);
		expect(checkVivadoClaims(claim, [WROTE, { ...run(), status: "error" }])[0]!.supported).toBe(false);
	});

	it("withholding keeps the rest and says why, in both languages", () => {
		const answer = "I wrote boards/rfsoc/base/add_ila.tcl. The block design has been validated and saved.";
		const claims = checkVivadoClaims(answer, [WROTE]);
		const en = withholdVivadoClaims(answer, claims, false);
		expect(en).toContain("I wrote boards/rfsoc/base/add_ila.tcl.");
		expect(en).not.toContain("validated and saved.");
		expect(en).toContain("Writing a script does not run it");
		expect(withholdVivadoClaims(answer, claims, true)).toContain("スクリプトを書いただけでは実行されません");
	});
});
