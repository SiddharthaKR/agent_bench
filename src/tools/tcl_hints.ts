/**
 * t09 (every graded round): the model rewrote check_timing.tcl to print WNS and WHS without reading a timing report or
 * loading vivado-batch, matching lines with `string match {WNS}` (true only for a line that is exactly "WNS") or
 * `{WNS.*:.*}` (a glob, not a regexp), so the values printed empty. Advice after an edit to a .tcl file that reads a
 * timing summary; the edit is kept. Only patterns naming a timing-report term are judged (Codex review: an unrelated
 * `string match {PASS} $status` is left alone). The layout is the vivado-batch skill's, checked by
 * test/tcl-hints.test.ts against the repository's met, failing and unconstrained reports with tclsh.
 */
const REPORT_TERM = /\b(?:WNS|WHS|TNS|THS|slack|timing|constraints?|endpoints?)\b|WNS\(ns\)|WHS\(ns\)/i;

export function tclReportHints(after: string, ja = false): string[] {
	if (!/timing_summary|\bWNS\b|\bWHS\b/.test(after)) return [];
	const hints: string[] = [];
	after.replace(/\r\n?/g, "\n").split("\n").forEach((line, i) => {
		if (hints.length >= 2) return;
		const m = /\bstring\s+match\s+(?:-nocase\s+)?(?:\{([^}]*)\}|"([^"]*)"|(\S+))/.exec(line.replace(/#.*$/, ""));
		const pattern = m && (m[1] ?? m[2] ?? m[3]);
		if (!pattern || pattern.startsWith("$") || !REPORT_TERM.test(pattern)) return;
		// A whole report sentence matched exactly can be a real line; a single term never is one on its own.
		if (!/[*?[]/.test(pattern) && /^[A-Za-z_][\w()]*:?$/.test(pattern)) {
			hints.push(ja
				? `${i + 1} 行目: string match {${pattern}} は行全体がちょうど "${pattern}" のときだけ真になります。* を使う (string match {*${pattern}*}) か regexp を使ってください。`
				: `Line ${i + 1}: string match {${pattern}} is true only for a line that is exactly "${pattern}". Use a * glob (string match {*${pattern}*}) or regexp.`);
		} else if (/\.\*/.test(pattern)) {
			hints.push(ja
				? `${i + 1} 行目: string match {${pattern}} はグロブで、.* は「ドット 1 文字のあと任意」という意味です。正規表現ではありません。正規表現なら regexp を使ってください。`
				: `Line ${i + 1}: string match {${pattern}} is a glob, where .* means a literal dot then anything; it is not a regular expression. Use regexp for a regular expression.`);
		}
	});
	if (/\bWNS\b|\bWHS\b/.test(after) && !/WNS\\?\(ns\\?\)/.test(after)) {
		hints.push(ja
			? "レポートの形式: Vivado の timing_summary レポートの Design Timing Summary は `名前: 値` の行ではなく表です。見出し行 `WNS(ns)  TNS(ns)  TNS Failing Endpoints ... WHS(ns) ...`、ダッシュの行、値の行が 1 行続きます (WNS は 1 番目、WHS は 5 番目の値)。負の値も - で始まるので、飛ばすのはダッシュと空白だけの行 (regexp {^[-\\s]+$}) に限ってください。制約がなければ値は NA です。パーサに頼る前にレポートを読む (または vivado-batch を読み込む) こと。値がないときは空文字ではなく NA と表示してください。"
			: "Report layout: in a Vivado timing_summary report, Design Timing Summary is a table, not `name: value` lines: a header line `WNS(ns)  TNS(ns)  TNS Failing Endpoints ... WHS(ns) ...`, a line of dashes, then one line of values (WNS is the 1st number, WHS the 5th). A negative value also starts with -, so skip only a line of dashes and spaces (regexp {^[-\\s]+$}). With no constraints the values are NA. Read a report (or load vivado-batch) before relying on the parser, and print NA when a value is missing rather than an empty string.");
	}
	return hints;
}
