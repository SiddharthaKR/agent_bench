import { simRuleHint } from "../error-library/match.ts";
import { timingHint, type TimingEvidence } from "../error-library/timing.ts";

/**
 * The hint wording lives in the built-in entries of library/errors/; the detection of the pattern stays here.
 * RV1b: `benchWritten` (the agent wrote or edited the bench in this session) leaves out the late-output inference: a
 * wrong expected value produces the same pattern, so it cannot tell which side is wrong (cd49f011-s2 t03 #4).
 */
export function simHints(lines: string[], { benchWritten = false } = {}): string[] {
	const hints: string[] = [];
	const pairs = lines.flatMap((line) => {
		if (!/\b(?:FAIL|FAILED|ERROR|MISMATCH)\b/i.test(line)) return [];
		const match = /\bgot\b\s*[=:]?\s*(\S+)\s+(?:wanted|expected)\b\s*[=:]?\s*(\S+)/i.exec(line);
		return match ? [{ got: match[1]!.toLowerCase(), wanted: match[2]!.toLowerCase() }] : [];
	});
	const late = pairs.filter((pair, index) => [1, 2].some((offset) => index >= offset && pair.got === pairs[index - offset]!.wanted));
	if (late.length >= 2 && !benchWritten) hints.push(simRuleHint("sim-late-output"));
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

/**
 * Hints for a failing command: the timing verdict from the whole mismatch sequence first (any
 * "expected X, got Y" style line, not only failure-word lines), then the older hints it does not repeat.
 */
export function commandSimHints(lines: string[], failures: string[], timingOn: boolean, evidence: TimingEvidence = {}): string[] {
	const timing = timingOn ? timingHint(lines, evidence) : undefined;
	const repeats = timing ? new Set([simRuleHint("sim-late-output"), simRuleHint("sim-x-value")]) : new Set<string>();
	return [...(timing ? [timing.text] : []), ...simHints(failures).filter((hint) => !repeats.has(hint))].slice(0, 2);
}
