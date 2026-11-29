import { simRuleHint } from "../error-library/match.ts";

/** The hint wording lives in the built-in entries of library/errors/; the detection of the pattern stays here. */
export function simHints(lines: string[]): string[] {
	const hints: string[] = [];
	const pairs = lines.flatMap((line) => {
		if (!/\b(?:FAIL|FAILED|ERROR|MISMATCH)\b/i.test(line)) return [];
		const match = /\bgot\b\s*[=:]?\s*(\S+)\s+(?:wanted|expected)\b\s*[=:]?\s*(\S+)/i.exec(line);
		return match ? [{ got: match[1]!.toLowerCase(), wanted: match[2]!.toLowerCase() }] : [];
	});
	const late = pairs.filter((pair, index) => [1, 2].some((offset) => index >= offset && pair.got === pairs[index - offset]!.wanted));
	if (late.length >= 2) hints.push(simRuleHint("sim-late-output"));
	if (lines.some((line) => /\bgot\b\s*[=:]?\s*[xz]+(?=\s|$)/i.test(line))) hints.push(simRuleHint("sim-x-value"));
	const failed = pairs.filter((pair) => !/^[xz]+$/i.test(pair.got));
	for (const value of new Set(failed.map((pair) => pair.got))) {
		const group = failed.filter((pair) => pair.got === value);
		if (group.length >= 3 && new Set(group.map((pair) => pair.wanted)).size > 1) {
			hints.push(simRuleHint("sim-saturation", value));
			break;
		}
	}
	return hints.slice(0, 2);
}
