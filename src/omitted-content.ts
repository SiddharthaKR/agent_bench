/** Context metadata, never executable replacement text. Shared by trimming and file tools. */
export const OMITTED_FILE_CONTENT = "(file text omitted; the current file is on disk)";

/** A read_file display line: right-aligned number, bar, space (see tools/util.ts numbered). */
const GUTTER = /^\s*(\d+)\| /;
/** The same gutter on a copied line; a numbered blank line may have lost its trailing space. */
const COPIED_GUTTER = /^\s*(\d+)\|(?: |$)/;
/** Text formats where a line may really start "N| ": never stripped. */
const KEEP_NUMBERED = /\.(?:md|markdown|rst|txt|csv|tsv|json|jsonl|ya?ml|xml|dat|hex|mem|coe|mif|log)$/i;

/**
 * RV4a: text copied from read_file with its line numbers still on: every non-blank line starts "N| ", at least two do, and
 * the numbers rise by exactly one. Returns the text without them (indentation after the gutter kept), or undefined, in
 * which case the refusal below still applies. Never in Markdown, text or data files.
 */
export function copiedLineNumbers(content: unknown, file: string): { text: string; first: number; last: number } | undefined {
	if (typeof content !== "string" || KEEP_NUMBERED.test(file)) return undefined;
	const lines = content.split(/\r\n?|\n/);
	const filled = lines.filter((line) => line.trim() !== "");
	if (filled.length < 2 || !filled.every((line) => COPIED_GUTTER.test(line))) return undefined;
	const numbers = filled.map((line) => Number(COPIED_GUTTER.exec(line)![1]));
	if (!numbers.every((n, i) => i === 0 || n === numbers[i - 1]! + 1)) return undefined;
	return { text: lines.map((line) => line.trim() === "" ? line : line.replace(COPIED_GUTTER, "")).join("\n"), first: numbers[0]!, last: numbers.at(-1)! };
}

/** The note a tool adds after writing text it stripped of copied line numbers. */
export function lineNumbersNote(stripped: { first: number; last: number }, ja = false): string {
	return ja
		? `注: 書き込む前に、各行の先頭にあった read_file の行番号（${stripped.first}| 〜 ${stripped.last}| ）を取り除きました。`
		: `Note: removed read_file's line numbers (${stripped.first}| to ${stripped.last}| ) from the start of each line before writing.`;
}

/** Args with copied line numbers stripped from content, and the stripped range for the note; the args unchanged otherwise. */
export function withoutCopiedLineNumbers<T extends Record<string, unknown>>(args: T, file: string): { args: T; stripped?: { first: number; last: number } } {
	const stripped = copiedLineNumbers(args.content, file);
	return stripped ? { args: { ...args, content: stripped.text }, stripped } : { args };
}

/**
 * Reject a copied metadata line, including when surrounded by otherwise valid statements, and text copied with
 * read_file's line numbers still on it (most non-blank lines start "NN| "; no source language starts a line so).
 */
export function omittedContentRefusal(content: unknown, file: string, replacement = "complete file contents"): string | undefined {
	if (typeof content !== "string") return undefined;
	const lines = content.split(/\r\n?|\n/);
	if (lines.some(line => line.trim() === OMITTED_FILE_CONTENT)) return `That is a placeholder from an earlier call, not file text. Read ${file} and send the ${replacement}.`;
	const filled = lines.filter(line => line.trim() !== "");
	const numbered = filled.filter(line => GUTTER.test(line));
	if (numbered.length >= 2 && numbered.length * 2 >= filled.length) {
		const first = numbered[0]!.match(GUTTER)![1];
		return `Nothing was written to ${file}: your text still has the line numbers read_file shows ("${first}| " at the start of a line). Send the ${replacement} without them. write_file replaces the whole file; to change some lines, use edit_text or replace_lines.`;
	}
	return undefined;
}
