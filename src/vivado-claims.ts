// An FPGA Agent answer may say that Vivado validated, saved, added, built or met timing only when Vivado ran in this turn
// after the last edit. Live RFSoC board check, 2026-12-21: qwen3-8b wrote add_ila.tcl and answered "The block design has been
// validated and saved" without running anything. Like the bench guard, this judges the answer's prose against the turn's
// own steps, never whether the design is correct.
import type { SessionEvent } from "./shared/api.ts";
import { CLAUSE, EDIT_TOOLS, UNCERTAIN, sentencesOf } from "./bench-evidence.ts";

type Step = Extract<SessionEvent, { type: "step" }>;
export interface VivadoClaim { sentence: string; supported: boolean }

const NOUN = /\b(?:block\s+design|bd|ila|ip(?:\s+cores?)?|bitstream|synthesis|implementation|timing|vivado|netlist|checkpoint)\b|ブロックデザイン|ILA|IP|ビットストリーム|合成|インプリメンテーション|配置配線|タイミング|Vivado/i;
/** "implemented using X" describes structure, not a Vivado run. */
const BY = String.raw`(?!\s+(?:using|with|by|as|through|via)\b)`;
const DONE = `validated|saved|added|synthesi[sz]ed|implemented${BY}|generated${BY}|built${BY}|connected|applied|instantiated`;
/** Vivado actions: a present-tense "is/are ..." with these is a result; "is connected" describes structure. */
const ACTION = `validated|saved|synthesi[sz]ed|implemented${BY}|built${BY}`;
/** With these, a bare "design" is enough to make a Vivado claim; a written file is not one. */
const STRONG = /\b(?:validated|synthesi[sz]ed|implemented)\b|検証|合成|実装/i;
const DESIGN = /\bdesign\b|デザイン/i;
/** A completed Vivado result: perfect or past passive, "successfully", "timing met", "synthesis passed". Past forms only in Japanese. */
const RESULT = new RegExp(String.raw`\b(?:(?:was|were|is|has\s+been)\s+(?:now\s+)?successful|succeeded|(?:has|have)\s+been\s+(?:successfully\s+)?(?:${DONE})|(?:was|were)\s+(?:now\s+)?(?:successfully\s+)?(?:${DONE})|(?:is|are)\s+(?:now\s+)?(?:successfully\s+)?(?:${ACTION})|successfully\s+(?:${DONE}|ran)|(?:${DONE})\s+successfully|timing\s+(?:is\s+|was\s+|has\s+been\s+)?met|(?:synthesis|implementation|validation|build)\s+(?:completed|succeeded|passed|finished)|pass(?:es|ed)\s+validation)\b|(?:検証|保存|追加|合成|生成|実装|接続)(?:しました|されました|済み|が完了しました)|され保存されました|タイミングを?満たしました|成功しました|パスしました`, "i");
/** Describes a run to come or one not made: an honest statement, not a result. */
const NOT_RUN = /\b(?:when|once|after|if)\s+(?:you\s+)?(?:run|source|execute)|\bwill\b|\bshould\b|\bwould\b|\bto\s+(?:run|source)\b|not\s+(?:yet\s+)?(?:been\s+)?(?:run|executed|sourced)|実行すると|実行後|実行してください|実行されていません|実行していません|まだ実行/i;
/** Tools that run Vivado or report its results; a shell counts only when its command runs Vivado or a Tcl script.
 * bd_apply succeeds only after Vivado applied, validated and saved the change (IL5a); bd_info only reads. */
const RUN_TOOLS = new Set(["vivado_build", "vivado_job", "vivado_report", "run_workflow", "bd_apply"]);
const SHELL_TOOLS = new Set(["run_shell", "host_run"]);
const VIVADO_COMMAND = /\b(?:vivado|xsct|xtclsh|vitis)\b|\.tcl\b/i;
const runsVivado = (s: Step) => RUN_TOOLS.has(s.tool) || SHELL_TOOLS.has(s.tool) && VIVADO_COMMAND.test(`${s.call ?? ""} ${s.target ?? ""}`);

const isClaim = (sentence: string) => sentence.split(CLAUSE).some((clause) => {
	const c = clause.trim();
	return c && (NOUN.test(c) || DESIGN.test(c) && STRONG.test(c)) && RESULT.test(c) && !UNCERTAIN.test(c) && !NOT_RUN.test(c) && !/\bunclear\b|不明確/i.test(c);
});

/** Each Vivado result claim of an answer, supported only by a successful Vivado run after this turn's last edit. */
export function checkVivadoClaims(answer: string, steps: Step[]): VivadoClaim[] {
	const prose = answer.replace(/(```|~~~)[\s\S]*?\1/g, " ");
	const done = steps.filter((s) => s.status === "ok");
	const lastEdit = done.reduce((at, s, i) => (EDIT_TOOLS.has(s.tool) ? i : at), -1);
	const ran = done.some((s, i) => i > lastEdit && runsVivado(s));
	return sentencesOf(prose).filter(isClaim).map((sentence) => ({ sentence, supported: ran }));
}

export const VIVADO_EVIDENCE_REMINDER = "Your answer says Vivado validated, saved, added or built something, but no Vivado run succeeded in this turn after the last edit. Writing a script does not run it. Say what you wrote, that it has not been run, and how to run it. Claim a Vivado result only from a run you made in this turn.";

/** The answer without its unsupported Vivado result sentences, with a localized note. */
export function withholdVivadoClaims(answer: string, claims: VivadoClaim[], ja: boolean): string {
	const out = claims.filter((c) => !c.supported);
	if (!out.length) return answer;
	let kept = answer;
	for (const claim of out) kept = kept.replace(claim.sentence, "");
	kept = kept.replace(/[ \t]+\n/g, "\n").replace(/[ \t]{2,}/g, " ").replace(/\n{3,}/g, "\n\n").trim();
	const note = ja
		? "（未確認: この回答は Vivado での検証・保存・追加・ビルドの結果に触れていましたが、このターンの最後の編集の後に成功した Vivado の実行がないため、その部分は表示していません。スクリプトを書いただけでは実行されません。）"
		: "(Not confirmed: this answer said Vivado validated, saved, added or built something, but no Vivado run succeeded in this turn after the last edit, so that part is withheld. Writing a script does not run it.)";
	return [kept, note].filter(Boolean).join("\n\n");
}
