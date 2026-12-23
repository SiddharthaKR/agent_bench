// RFSoC board t05 rerun (qwen3-8b, 2026-12-21): the Agent read the counter, ran the existing bench (which passed), changed
// nothing, and answered "The issue has been successfully fixed." A fix claim needs a file change in the session.
import { describe, expect, it } from "vitest";
import { checkFixClaims, withholdFixClaims } from "../src/fix-claims.ts";

type Step = Parameters<typeof checkFixClaims>[1][number];
let n = 0;
const step = (tool: string, status = "ok"): Step => ({ type: "step", id: `s${++n}`, tool, target: "rtl/counter.sv", status, thinking: "", call: "", result: "" } as Step);
const READ_AND_SIM = [step("read_file"), step("run_sim")];
const claimsOf = (answer: string, steps: Step[] = READ_AND_SIM) => checkFixClaims(answer, steps).filter((c) => !c.supported).map((c) => c.sentence);

describe("fix claims", () => {
	it.each([
		["en", ["The issue has been successfully fixed.", "I fixed the wrap-around in the counter.", "The bug is now fixed and the simulation passes.", "I have corrected the counter width."]],
		["ja", ["問題を修正しました。", "カウンタの不具合は修正されました。", "バグは解決しました。"]],
	])("[%s] a claim with no edit is unsupported", (_lang, sentences) => {
		for (const sentence of sentences) expect(claimsOf(sentence)).toEqual([sentence]);
	});

	it.each([
		["en", ["The bug is not fixed yet; the counter is 3 bits wide.", "Nothing was changed.", "Once this is fixed, latched will assert at 8.", "It might be fixed by widening the counter.", "To fix it, widen COUNTER_WIDTH."]],
		["ja", ["まだ修正していません。", "COUNTER_WIDTH を広げれば解決するはずです。"]],
	])("[%s] honest or future statements are not claims", (_lang, sentences) => {
		for (const sentence of sentences) expect(claimsOf(sentence)).toEqual([]);
	});

	// Codex CR-09 (c6d8-s1 t05): "The issue was already fixed in the code …" slipped past "was fixed"; one adverb between
	// the auxiliary and the verb is the same claim. The Japanese stative form is too. "not already fixed" stays honest.
	it.each([
		["en", ["The issue was already fixed in the code by casting the counter to an unsigned value before comparison.", "The bug is already fixed.", "I have already corrected the counter width."]],
		["ja", ["この問題はすでに修正されています。"]],
	])("[%s] a claim with one adverb before the verb is still a claim", (_lang, sentences) => {
		for (const sentence of sentences) expect(claimsOf(sentence)).toEqual([sentence]);
		expect(claimsOf("The counter was not already fixed in this file.")).toEqual([]);
	});

	it("a successful edit supports the claim; a rejected or failed one does not", () => {
		expect(claimsOf("The issue has been fixed.", [step("edit_text"), step("run_sim")])).toEqual([]);
		expect(claimsOf("The issue has been fixed.", [step("edit_text", "rejected")])).toHaveLength(1);
		expect(claimsOf("The issue has been fixed.", [step("write_file", "error")])).toHaveLength(1);
	});

	// Narrowed after the RFSoC board comparison: a sentence about another tool's release is not a claim about this project, and a
	// shell command that writes a file is an edit.
	it.each([
		["en", ["This bug was fixed in Vivado 2023.1.", "The race was fixed upstream in PYNQ v3.0.", "It was resolved in release 2.4 of the driver."]],
		["ja", ["この不具合は Vivado 2023.1 で修正されました。"]],
	])("[%s] a fix in another tool's version or release is not a claim", (_lang, sentences) => {
		for (const sentence of sentences) expect(claimsOf(sentence)).toEqual([]);
	});

	it("a successful shell command that writes a file supports the claim; one that only reads does not", () => {
		const shell = (command: string, status = "ok") => ({ ...step("run_shell", status), call: `@tool run_shell\ncommand: ${command}\n@end` } as Step);
		expect(claimsOf("The issue has been fixed.", [shell("sed -i 's/3/5/' rtl/counter.sv")])).toEqual([]);
		expect(claimsOf("The issue has been fixed.", [shell("python fix.py > rtl/counter.sv")])).toEqual([]);
		expect(claimsOf("The issue has been fixed.", [shell("ls rtl")])).toHaveLength(1);
		expect(claimsOf("The issue has been fixed.", [shell("sed -i 's/3/5/' rtl/counter.sv", "error")])).toHaveLength(1);
	});

	it("withholds the sentence with a localized note", () => {
		const answer = "The issue has been successfully fixed. The bench passed.";
		const claims = checkFixClaims(answer, READ_AND_SIM);
		expect(withholdFixClaims(answer, claims, false)).toMatch(/^The bench passed\.\n\n\(Not confirmed: .*no file was changed/);
		expect(withholdFixClaims("問題を修正しました。", checkFixClaims("問題を修正しました。", READ_AND_SIM), true)).toContain("ファイルは変更されていません");
	});
});

// Codex CR-09 residual: sentences that state the result works, judged only where the turn's evidence contradicts them.
describe("success sentences", () => {
	it("finds stated results in English and Japanese", async () => {
		const { successSentences } = await import("../src/fix-claims.ts");
		expect(successSentences("The issue was in the compare. The simulation passed, confirming that the fix works. No further changes are needed.")).toEqual(["The simulation passed, confirming that the fix works."]);
		for (const s of ["The counter now works as expected.", "The design works correctly for 8 and 16.", "The bench verified the wrap.", "After the fix, it works.", "シミュレーションで正しく動作することを確認しました。", "修正後、期待どおりに動作します。"]) expect(successSentences(s), s).toEqual([s]);
	});
	it("leaves descriptions, hedges, conditions and admitted gaps", async () => {
		const { successSentences } = await import("../src/fix-claims.ts");
		for (const s of ["The counter works by incrementing on each clock.", "Once the width is widened, it should work.", "If you widen W, the design works correctly.", "I could not confirm the 16 case.", "The 8 case is not verified.", "The fix would work for 16 as well.", "To verify that the fix works, we can run a simulation.", "I will run a simulation to confirm it.", "カウンタはクロックごとに増加します。", "幅を広げれば正しく動作するはずです。"]) expect(successSentences(s), s).toEqual([]);
	});
});
