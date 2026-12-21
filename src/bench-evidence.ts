// REL3-A6 K2: an FPGA Agent answer may say what a testbench expects or shows only with this turn's evidence for that
// claim. This judges the prose of the answer and the turn's own tool steps, never whether any HDL is correct.
import type { SessionEvent } from "./shared/api.ts";

type Step = Extract<SessionEvent, { type: "step" }>;
export type BenchVerdict = "supported" | "missing" | "contradicted";
export interface BenchClaim { sentence: string; verdict: BenchVerdict }

const BENCH_NOUN = /\b(?:test\s*-?\s*benche?s?|benche?s?|scoreboards?|self-checking)\b|テストベンチ|スコアボード|ベンチ/i;
/** Says the bench was not read or its expectation is unknown: an honest statement, not a claim. */
export const UNCERTAIN = /\b(?:not\s+(?:yet\s+)?(?:read|seen|opened|checked|run|verified|confirmed)|(?:haven't|have\s+not|did\s+not|didn't|could\s+not|couldn't)\s+(?:yet\s+)?(?:read|see|open|check|run|find|verify|confirm)|unknown|unverified|unconfirmed|no\s+(?:test\s*)?bench\s+was\s+(?:read|run|found)|no\s+mention\s+of|no\s+(?:test\s*-?\s*)?benche?s?(?:\s+files?)?\s+(?:was|were|is|are)\s+(?:found|seen|mentioned|inspected|listed|present|identified)|not\s+(?:evident|clear|apparent|identified)|(?:cannot|can't|can\s+not|unable\s+to)\s+(?:confirm|tell|say|determine|verify)|would\s+(?:be\s+)?(?:need(?:ed)?|necessary|required)|needs?\s+to\s+be\s+(?:read|inspected|checked|run)|not\s+(?:detailed|available|described|shown)|(?:is|are)\s+needed)\b|読んでいない|読んでいません|読めていない|未確認|不明|確認していない|確認していません|確認できません|確認できない|実行していない|実行していません|見つからな|見当たりません|見当たらない|記述はありません|調べる必要|読む必要|確認する必要/i;
const PASS = /\b(?:pass(?:es|ed|ing)?|succeed(?:s|ed)?|green)\b|合格|パス|成功|通る|通り|通った/i;
const FAIL = /\b(?:fail(?:s|ed|ing|ure)?|errors?\s+out|reports?\s+(?:an?\s+)?(?:error|mismatch)|red)\b|失敗|落ちる|エラーにな|不合格/i;
/** Clause boundaries: uncertainty in one clause does not cover an assertion in the next. */
export const CLAUSE = /,?\s*\b(?:but|however|although|though|yet|whereas)\b|;|が、|けど|しかし|ですが|ものの/i;
/** A bench source file: an HDL or test source in a bench folder or named like a bench. Not a README or other notes. */
const BENCH_FILE = /(?:(?:^|[\\/])(?:tb|tbs|tests?|sim|verif(?:ication)?)[\\/](?:.*[\\/])?[^\\/]+|(?:^|[\\/])(?:tb_[^\\/]*|[^\\/]*_tb|[^\\/]*testbench[^\\/]*|[^\\/]*scoreboard[^\\/]*|test_[^\\/]*))\.(?:sv|svh|v|vh|vhd|vhdl|py|cpp)$/i;
const SIM_TOOLS = /^(?:run_sim|simulate|run_tests?|cocotb\w*)$/;
export const EDIT_TOOLS = new Set(["write_file", "replace_lines", "edit_text", "apply_patch", "delete_file", "rename_file"]);

/** Sentences end at . ! ? followed by space or the end, so a filename such as tb_fifo.sv stays inside its sentence. */
export const sentencesOf = (text: string) => text.split(/(?<=[.!?])(?=\s|$)|(?<=[。！？])|\n+/).map((s) => s.trim()).filter(Boolean);
/** What a bench does or gave: naming a file as a bench, listing benches or a heading is not a claim (live RFSoC-PYNQ overviews). */
const BEHAVIOR = /\b(?:expect\w*|checks?|checked|checking|verif(?:y|ies|ied)|validat(?:es|ed)|driv(?:e|es|ed|ing)|appl(?:y|ies|ied)|compar(?:e|es|ed|ing)|asserts?|asserted|stimulat\w*|waits?|waited|sampl(?:e|es|ed)|writes?|wrote|reads?\b|monitors?|monitored|covers?|covered|ensures?|confirm(?:s|ed)?|shows?|showed|shown|reports?|reported|exercis\w*|toggles?|toggled|counts?|measures?)\b|期待|チェック|検証|確認|駆動|比較|書き込|読み出|待ち|待つ|示し|示す|報告|監視/i;
const isClaim = (sentence: string) => BENCH_NOUN.test(sentence) && sentence.split(CLAUSE).some((clause) => clause.trim() && !UNCERTAIN.test(clause) && (BEHAVIOR.test(clause) || PASS.test(clause) || FAIL.test(clause)));
const basename = (file: string) => file.replace(/\\/g, "/").split("/").pop() ?? file;
/** Modules declared in the design sources read this turn: the subject a relevant bench must exercise. */
const designModules = (reads: Step[]) => new Set(reads.filter((s) => !BENCH_FILE.test(s.target ?? "")).flatMap((s) => [...String(s.result ?? "").matchAll(/\bmodule\s+([A-Za-z_]\w*)/g)].map((m) => m[1]!)));

/**
 * Each bench claim of an answer, with its verdict against this turn's steps. An expectation needs a current read of a
 * relevant bench source: named in the claim, or one that instantiates a design module read this turn, and not edited
 * after the read. An outcome needs a simulation run after the last edit whose actual result matches the claim; a run
 * with the opposite result contradicts it. A read alone cannot show an outcome. Map and search hits, failed or
 * refused steps and unrelated tools never count.
 */
export function checkBenchClaims(answer: string, steps: Step[]): BenchClaim[] {
	// A fenced block is quoted source, not a claim.
	const prose = answer.replace(/(```|~~~)[\s\S]*?\1/g, " ");
	const done = steps.filter((s) => s.status === "ok");
	const lastEdit = done.reduce((at, s, i) => (EDIT_TOOLS.has(s.tool) ? i : at), -1);
	const runs = done.filter((s, i) => SIM_TOOLS.test(s.tool) && i > lastEdit && s.simOutcome && (s.simOutcome.status === "passed" || s.simOutcome.status === "failed"));
	const modules = designModules(done.filter((s) => s.tool === "read_file"));
	const benchReads = done.filter((s, i) => s.tool === "read_file" && BENCH_FILE.test(s.target ?? "")
		&& !done.slice(i + 1).some((later) => EDIT_TOOLS.has(later.tool) && later.target === s.target));
	return sentencesOf(prose).filter(isClaim).map((sentence): BenchClaim => {
		const says = FAIL.test(sentence) ? "failed" : PASS.test(sentence) ? "passed" : undefined;
		if (says) {
			const run = runs.at(-1);
			return { sentence, verdict: !run ? "missing" : run.simOutcome!.status === says ? "supported" : "contradicted" };
		}
		if (runs.length) return { sentence, verdict: "supported" };
		const relevant = benchReads.some((s) => sentence.includes(basename(s.target ?? "\0"))
			|| [...String(s.result ?? "").matchAll(/\b([A-Za-z_]\w*)\s*(?:#\s*\(|\s[A-Za-z_]\w*\s*\()/g)].some((m) => modules.has(m[1]!)));
		return { sentence, verdict: relevant ? "supported" : "missing" };
	});
}

/** The answer without its unsupported bench sentences, with a localized note that says what was withheld and why. */
export function withholdBenchClaims(answer: string, claims: BenchClaim[], ja: boolean): string {
	const out = claims.filter((c) => c.verdict !== "supported");
	let kept = answer;
	for (const claim of out) kept = kept.replace(claim.sentence, "");
	kept = kept.replace(/[ \t]+\n/g, "\n").replace(/[ \t]{2,}/g, " ").replace(/\n{3,}/g, "\n\n").trim();
	const notes: string[] = [];
	if (out.some((c) => c.verdict === "missing")) notes.push(ja
		? "（未確認: この回答はテストベンチの期待や結果に触れていましたが、このターンで関係するベンチを読んでも実行してもいないため、その部分は表示していません。ベンチの期待は不明です。）"
		: "(Not confirmed: this answer described what a testbench expects or shows, but no bench was read or run in this turn for it, so that part is withheld. The bench's expectation is unknown.)");
	if (out.some((c) => c.verdict === "contradicted")) notes.push(ja
		? "（矛盾: この回答のベンチ結果の記述は、このターンのシミュレーション結果と矛盾するため、表示していません。）"
		: "(Contradicted: this answer's statement of a bench result contradicts this turn's simulation result, so it is withheld.)");
	return [kept, ...notes].filter(Boolean).join("\n\n");
}
