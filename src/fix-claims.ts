// An answer may say a problem is fixed only when a file was changed. RFSoC board t05 rerun (qwen3-8b, 2026-12-21): the Agent
// read the counter, ran the existing bench (which passed), changed nothing, and answered "The issue has been successfully
// fixed." Like the bench and Vivado guards, this judges the answer's prose against the session's steps, never the fix.
import type { SessionEvent } from "./shared/api.ts";
import { CLAUSE, EDIT_TOOLS, UNCERTAIN, sentencesOf } from "./bench-evidence.ts";

type Step = Extract<SessionEvent, { type: "step" }>;
export interface FixClaim { sentence: string; supported: boolean }

const FIXED = "fixed|corrected|resolved|repaired";
/** One adverb between the auxiliary and the verb is the same claim: "was already fixed", "is now correctly fixed" (Codex CR-09). */
const ADVERB = String.raw`(?:(?:already|also|now|indeed|\w+ly)\s+)?`;
const CLAIM = new RegExp(String.raw`\b(?:(?:has|have)\s+been|was|were|(?:is|are))\s+${ADVERB}(?:${FIXED})\b|\bI(?:'ve|\s+have)?\s+${ADVERB}(?:${FIXED})\b|\bsuccessfully\s+(?:${FIXED})\b|(?:修正|解決|修復)(?:しました|されました|されています|済みです)|直しました|直りました`, "i");
/** About another tool's release, not this project: "fixed in Vivado 2023.1", "fixed upstream in PYNQ v3.0". */
const ELSEWHERE = /\b(?:version|releases?|upstream|errata)\b|\b(?:19|20)\d{2}\.\d\b|\bv\d+\.\d+|バージョン|リリース/i;
/** A shell command that writes a file: in-place edits, redirection, copies, moves, deletes, patches. */
const SHELL_TOOLS = new Set(["run_shell", "host_run"]);
const WRITES = /\bsed\s+(?:-\w*\s+)*-i|\bperl\s+-\w*i|>>?\s*[\w./\\"'-]|\btee\b|\b(?:mv|cp|rm|patch|truncate)\s|\bgit\s+(?:apply|am|checkout|restore)\b|\b(?:Set|Add|Out)-(?:Content|File)\b/i;
const changesFiles = (s: Step) => s.status === "ok" && (EDIT_TOOLS.has(s.tool) || SHELL_TOOLS.has(s.tool) && WRITES.test(s.call ?? ""));
/** A condition or a time to come: "once this is fixed", "when it was fixed". */
const CONDITION = /\b(?:once|when|if|after|until|unless)\b|たら|れば|なら/i;

const isClaim = (sentence: string) => sentence.split(CLAUSE).some((clause) => {
	const c = clause.trim();
	return c && CLAIM.test(c) && !UNCERTAIN.test(c) && !CONDITION.test(c) && !ELSEWHERE.test(c);
});

/** Each "it is fixed" sentence about this project, supported only when an edit tool or a file-writing shell command succeeded. */
export function checkFixClaims(answer: string, steps: Step[]): FixClaim[] {
	const prose = answer.replace(/(```|~~~)[\s\S]*?\1/g, " ");
	const changed = steps.some(changesFiles);
	return sentencesOf(prose).filter(isClaim).map((sentence) => ({ sentence, supported: changed }));
}

export const FIX_EVIDENCE_REMINDER = "Your answer says the problem is fixed, but no file was changed. If a change is needed, make it and run the check; otherwise say plainly that nothing was changed and what you found.";

/**
 * Codex CR-09: a sentence saying the result works or was shown to work. Judged only when this turn's own evidence says the
 * request is not done (no requested change, or reported cases no passing simulation set), never from the wording alone.
 * "The counter works by incrementing" describes a design; "the fix works", "now works", "confirms that" state a result.
 */
const SUCCESS = new RegExp(String.raw`\b(?:fix|change|design|repair|it|this|that)\s+(?:now\s+)?works\b|\bnow\s+works\b|\bworks?\s+(?:now|correctly|properly|fine|as\s+(?:intended|expected))\b|\bfunctions?\s+(?:correctly|properly|as\s+(?:intended|expected))\b|\bconfirm(?:s|ed|ing)\b|\b(?:verifies|verified|verifying|validates|validated|validating|demonstrates|demonstrated|demonstrating|proves|proved|proving)\b|正しく動作|期待どおり(?:に)?動作|動作(?:します|しています|しました|することを確認)|確認(?:でき|し)ました|検証(?:でき|し)ました|解消(?:しました|されました)`, "i");

/** A result that may come: "once it is fixed this works". "After the fix, it works" states a result. */
const HYPOTHETICAL = /\b(?:once|if|unless|until|would|could|should|might|may|can|will|shall|let's|let\s+me|to\s+(?:verify|confirm|check|ensure|show|test|prove|validate|demonstrate))\b|たら|れば|なら|はず|ために|しましょう|してみます/i;

/** The sentences of an answer that state success (see SUCCESS), hedged and conditional ones excepted. */
export function successSentences(answer: string): string[] {
	const prose = answer.replace(/(```|~~~)[\s\S]*?\1/g, " ");
	return sentencesOf(prose).filter((sentence) => sentence.split(CLAUSE).some((clause) => {
		const c = clause.trim();
		return c && SUCCESS.test(c) && !UNCERTAIN.test(c) && !HYPOTHETICAL.test(c) && !ELSEWHERE.test(c);
	}));
}

/** The answer without success sentences that this turn's evidence contradicts, with a localized note (Codex CR-09). */
export function withholdSuccessClaims(answer: string, sentences: string[], ja: boolean): string {
	if (!sentences.length) return answer;
	let kept = answer;
	for (const sentence of sentences) kept = kept.replace(sentence, "");
	kept = kept.replace(/[ \t]+\n/g, "\n").replace(/[ \t]{2,}/g, " ").replace(/\n{3,}/g, "\n\n").trim();
	const note = ja
		? "（未確認: この回答は結果が動作する、または確認されたと述べていましたが、このターンの検証は依頼された変更や場合を示していないため、その部分は表示していません。）"
		: "(Not confirmed: this answer said the result works or was confirmed, but this turn's checks do not show the requested change or cases, so that part is withheld.)";
	return [kept, note].filter(Boolean).join("\n\n");
}

/** The answer without its unsupported fix sentences, with a localized note. */
export function withholdFixClaims(answer: string, claims: FixClaim[], ja: boolean): string {
	const out = claims.filter((c) => !c.supported);
	if (!out.length) return answer;
	let kept = answer;
	for (const claim of out) kept = kept.replace(claim.sentence, "");
	kept = kept.replace(/[ \t]+\n/g, "\n").replace(/[ \t]{2,}/g, " ").replace(/\n{3,}/g, "\n\n").trim();
	const note = ja
		? "（未確認: この回答は修正済みと述べていましたが、ファイルは変更されていません。そのため、その部分は表示していません。）"
		: "(Not confirmed: this answer said the problem was fixed, but no file was changed, so that part is withheld.)";
	return [kept, note].filter(Boolean).join("\n\n");
}
