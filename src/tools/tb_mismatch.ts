/**
 * TB-R3: the first failing check of a run, explained from the bench's own CHECKS section. t03 (c7880aa4-s1, 493466b-s1):
 * a run showed only "FAIL q got 0 wanted 5"; the model then changed scaffold lines or expected values without knowing
 * which check failed, what the inputs were, or what the signal was one sample earlier.
 *
 * Only for a section without loops, whose n-th executed check is its n-th check call; otherwise only the values are
 * named. A sample is taken after a tick (one clock); the previous sample of the same signal is known only when it
 * passed (observed = expected then). Nothing here judges whether the expectation or the design is wrong.
 */
import { blank } from "./hdl_check.ts";

const CHECK_LINE = /^(PASS|FAIL) (\S+)(?: got (\S+) wanted (\S+))?\s*$/;
const NOT_A_CHECK = /^(?:FAIL (?:no checks ran|timeout)|ALL TESTS PASSED|\d+ TESTS FAILED)/;

export interface StaticCheck { line: number; text: string; name: string; got: string; wanted: string; ticks: number; inputs: string[] }

/** A number the bench states outright (5, 4'b0101, 'hf), so a pass shows the sampled value. */
const LITERAL = /^(?:\d+|\d*'[sS]?[bBoOdDhH][0-9a-fA-F_]+)$/;
const MAX_TEXT = 120;
const MAX_INPUTS = 8;
const clip = (text: string, max = MAX_TEXT) => text.length > max ? `${text.slice(0, max - 3)}...` : text;

/** The check calls of a section, in order, with the inputs assigned and ticks passed before each. */
export function sectionChecks(source: string): { checks: StaticCheck[]; loops: boolean } | undefined {
	const lines = source.replace(/\r\n?/g, "\n").split("\n");
	const begin = lines.findIndex((line) => line.includes("CHECKS BEGIN"));
	const end = lines.findIndex((line) => line.includes("CHECKS END"));
	if (begin === -1 || end <= begin) return undefined;
	const section = lines.slice(begin + 1, end);
	// Keywords are looked for with strings and comments blanked; calls are read with only comments removed.
	if (blank(section.join("\n")).split("\n").some((line) => /\b(?:repeat|for|while|forever|if|case)\b/.test(line))) return { checks: [], loops: true };
	const plain = section.join("\n").replace(/\/\*[^]*?\*\//g, (c) => c.replace(/[^\n]/g, " ")).split("\n").map((line) => line.replace(/\/\/.*$/, ""));
	const inputs = new Map<string, string>();
	const checks: StaticCheck[] = [];
	let ticks = 0;
	plain.forEach((text, index) => {
		for (const statement of text.split(";").map((part) => part.trim()).filter(Boolean)) {
			const call = /^(check(?:_hex)?)\s*\(\s*"([^"]*)"\s*,\s*([^,]+),\s*(.+)\)$/.exec(statement);
			if (call) checks.push({ line: begin + 2 + index, text: statement, name: call[2]!, got: call[3]!.replace(/\s+/g, ""), wanted: call[4]!.trim(), ticks, inputs: [...inputs].map(([k, v]) => `${k} = ${v}`) });
			else if (/^tick$/.test(statement)) ticks++;
			else {
				// A leading delay (#10 reset = 0, cd49f011-s2 t03) is part of the assignment.
				const assign = /^(?:#\s*\d+\s*)?([A-Za-z_]\w*(?:\[[^\]]*\])?)\s*=\s*(.+)$/.exec(statement);
				if (assign) inputs.set(assign[1]!, assign[2]!.trim());
			}
		}
	});
	return { checks, loops: false };
}

const ordinal = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : ["th", "st", "nd", "rd"][n % 10] ?? "th"}`;

/** One bounded explanation of the run's first failing check, or undefined when the output has none. */
export function firstMismatch(sources: readonly { rel: string; text: string }[], output: readonly string[]): string | undefined {
	// Only a generated bench (CHECKS markers) prints its checks as "PASS name" / "FAIL name got .. wanted ..".
	const bench = sources.find((source) => source.text.includes("CHECKS BEGIN"));
	if (!bench) return undefined;
	const executed = output.map((line) => line.trim()).filter((line) => !NOT_A_CHECK.test(line)).map((line) => CHECK_LINE.exec(line)).filter((m): m is RegExpExecArray => !!m);
	const at = executed.findIndex((m) => m[1] === "FAIL");
	if (at === -1) return undefined;
	const failure = executed[at]!;
	const values = failure[3] !== undefined ? `expected ${failure[4]}, observed ${failure[3]}` : "values not printed";
	const caution = "Before changing an expected value, check it against the request and the design; never copy the observed value into the check.";
	const parsed = sectionChecks(bench.text);
	const check = parsed && !parsed.loops ? parsed.checks[at] : undefined;
	if (!check || check.name !== failure[2]) {
		return `First mismatch: label "${clip(failure[2]!, 60)}", the ${ordinal(at + 1)} check that ran: ${values}.${parsed?.loops ? " (The section has loops or conditions, so the failing call's line is not named.)" : ""} ${caution}`;
	}
	// Codex 10:30 review: the previous sample is of the same sampled expression (not the same label), and only when
	// that check passed against a stated number, so its value is known.
	const earlier = parsed!.checks.slice(0, at).map((c, i) => ({ c, i })).filter(({ c }) => c.got === check.got).at(-1);
	const prior = earlier && executed[earlier.i]?.[1] === "PASS" && LITERAL.test(earlier.c.wanted)
		? ` Previous sample of ${clip(check.got, 60)} (${bench.rel}:${earlier.c.line}, after section tick ${earlier.c.ticks}): ${earlier.c.wanted}, as expected.`
		: "";
	const shown = check.inputs.slice(-MAX_INPUTS);
	const inputs = shown.length
		? ` Inputs set in the section by then: ${clip(shown.join(", "), 200)}${check.inputs.length > shown.length ? ` (and ${check.inputs.length - shown.length} more)` : ""}.`
		: " No inputs were set in the section before it.";
	return `First mismatch: ${bench.rel}:${check.line} \`${clip(check.text)}\` (signal ${clip(check.got, 60)}, label "${clip(check.name, 60)}"), the ${ordinal(at + 1)} check that ran, after section tick ${check.ticks} (tick as the bench defines it): ${values}.${inputs}${prior} ${caution}`;
}
