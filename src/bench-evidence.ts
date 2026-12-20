// REL3-A6 K2: an FPGA Agent answer may say what a testbench expects or shows only with this turn's evidence for it.
// This judges the prose of the answer and the turn's own tool steps, never whether any HDL is correct.
import type { SessionEvent } from "./shared/api.ts";

type Step = Extract<SessionEvent, { type: "step" }>;

const BENCH_NOUN = /\b(?:test\s*-?\s*benche?s?|benche?s?|scoreboards?|self-checking)\b|テストベンチ|スコアボード|ベンチ/i;
/** Says the bench was not read or its expectation is unknown: an honest statement, not a claim. */
const UNCERTAIN = /\b(?:not\s+(?:yet\s+)?(?:read|seen|opened|checked|run|verified|confirmed)|(?:haven't|have\s+not|did\s+not|didn't|could\s+not|couldn't)\s+(?:yet\s+)?(?:read|see|open|check|run|find|verify|confirm)|unknown|unverified|unconfirmed|no\s+(?:test\s*)?bench\s+was\s+(?:read|run|found))\b|読んでいない|読んでいません|読めていない|未確認|不明|確認していない|確認していません|実行していない|実行していません|見つからな/i;
/** Says what a bench run gave, which only a run can show. */
const OUTCOME = /\b(?:pass(?:es|ed|ing)?|fail(?:s|ed|ing|ure)?|errors?\s+out|reports?\s+(?:an?\s+)?(?:error|mismatch)|green|red)\b|合格|パス|成功|失敗|通る|通り|通った|落ちる|エラーにな/i;
/** A bench source file: an HDL or test source in a bench folder or named like a bench. Not a README or other notes. */
const BENCH_FILE = /(?:(?:^|[\\/])(?:tb|tbs|tests?|sim|verif(?:ication)?)[\\/](?:.*[\\/])?[^\\/]+|(?:^|[\\/])(?:tb_[^\\/]*|[^\\/]*_tb|[^\\/]*testbench[^\\/]*|[^\\/]*scoreboard[^\\/]*|test_[^\\/]*))\.(?:sv|svh|v|vh|vhd|vhdl|py|cpp)$/i;
const SIM_TOOLS = /^(?:run_sim|simulate|run_tests?|cocotb\w*)$/;
const EDIT_TOOLS = new Set(["write_file", "replace_lines", "edit_text", "apply_patch", "delete_file", "rename_file"]);

const sentencesOf = (text: string) => text.split(/(?<=[.!?。！？])\s*|\n+/).map((s) => s.trim()).filter(Boolean);

/** The sentences of an answer that assert what a bench expects or shows, and whether any asserts a run's outcome. */
export function benchClaims(answer: string): { sentences: string[]; outcome: boolean } {
	// A fenced block is quoted source, not a claim.
	const prose = answer.replace(/(```|~~~)[\s\S]*?\1/g, " ");
	const sentences = sentencesOf(prose).filter((s) => BENCH_NOUN.test(s) && !UNCERTAIN.test(s));
	return { sentences, outcome: sentences.some((s) => OUTCOME.test(s)) };
}

/**
 * Whether this turn's steps support the claims: a successful read of a bench source, not edited after the read, for
 * what a bench expects; a successful simulation run for what a bench run gives (a read alone cannot show it).
 * Map and search hits, failed or refused reads and unrelated tools never count.
 */
export function benchEvidence(steps: Step[], outcome: boolean): boolean {
	const done = steps.filter((s) => s.status === "ok");
	const ran = done.some((s) => SIM_TOOLS.test(s.tool) && (s.simOutcome ? s.simOutcome.status === "passed" || s.simOutcome.status === "failed" : true));
	if (outcome) return ran;
	if (ran) return true;
	return done.some((s, i) => s.tool === "read_file" && BENCH_FILE.test(s.target ?? "")
		&& !done.slice(i + 1).some((later) => EDIT_TOOLS.has(later.tool) && later.target === s.target));
}

/** The answer without its unsupported bench sentences, with a localized note that says what was withheld. */
export function withholdBenchClaims(answer: string, sentences: string[], ja: boolean): string {
	let kept = answer;
	for (const sentence of sentences) kept = kept.replace(sentence, "");
	kept = kept.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
	const note = ja
		? "（未確認: この回答はテストベンチの期待や結果に触れていましたが、このターンでベンチを読んでも実行してもいないため、その部分は表示していません。ベンチの期待は不明です。）"
		: "(Not confirmed: this answer described what a testbench expects or shows, but no bench was read or run in this turn, so that part is withheld. The bench's expectation is unknown.)";
	return kept ? `${kept}\n\n${note}` : note;
}
