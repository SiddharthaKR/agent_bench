/**
 * What a hint looks like inside text the model sees, so every counter uses one definition.
 * A rule hint is a built-in line ("Hint: ..."); a library hint carries the error library's provenance wording.
 */
export interface HintCounts { library: number; rule: number }

// The provenance wording has no colon before its closing "): ", which keeps this match exact.
const HINT_LINE = /^[ \t]*Hint(?: from the error library \([^)]*\))?:/;
const LIBRARY_LINE = /^[ \t]*Hint from the error library /;

/** Hint lines in a block of text. A mention of "Hint:" in the middle of a sentence does not count. */
export function countHintLines(text: string): HintCounts {
	const counts: HintCounts = { library: 0, rule: 0 };
	for (const line of text.match(/^.*$/gm) ?? []) {
		if (!HINT_LINE.test(line)) continue;
		if (LIBRARY_LINE.test(line)) counts.library++; else counts.rule++;
	}
	return counts;
}

export function addHintCounts(a: HintCounts, b: HintCounts): HintCounts {
	return { library: a.library + b.library, rule: a.rule + b.rule };
}

/** Hints present in each scope of one trace: the first request (the task prompt) and every later one (tool results). */
export interface TraceHints { prompt: HintCounts; toolResult: HintCounts }

export function totalHintLines(text: string): number {
	const counts = countHintLines(text);
	return counts.library + counts.rule;
}
