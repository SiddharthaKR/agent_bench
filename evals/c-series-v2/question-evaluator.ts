export const QUESTION_EVALUATOR_VERSION = "c-series-question-v2.0.0";

/** Bounded claim rubric, independent of the solver. See README for the simulation oracle and limits. */
export function evaluatePwmAnswer(answer: string, edited = false) {
	const text = answer.toLowerCase().replace(/[`*]/g, "").replace(/\s+/g, " ");
	const sentences = text.split(/[.!?](?:\s|$)/);
	const boundary = /maximum|terminal[- ]count|rollover|wrap|all[- ]ones|(?:cnt|counter)[^.;]{0,35}(?:255|0xff)|(?:end|start|boundary) of (?:the |a )?(?:pwm )?period|period boundary|\{\s*width\s*\{\s*1'b1\s*\}\s*\}/;
	const capture = /captur|sampl|latch|duty_q[^.;]{0,40}updat|(?:duty|input|register)[^.;]{0,30}(?:updat|load)/;
	const next = /(?:next|following|subsequent) (?:clock(?: (?:cycle|edge))?|cycle|edge)|one (?:clock )?(?:cycle |edge )?later|one clock(?: cycle)? after|(?:the )?clock (?:cycle|edge) after (?:the )?(?:capture|update)/;
	const output = /output|pwm_out|(?:new|duty) (?:value|setting)[^.;]{0,35}(?:effect|affect)/;
	const contradictions: string[] = [];
	for (const sentence of sentences) {
		// A phase-dependent bound is valid; an asserted fixed input-change delay is not.
		if (/latency|delay|before[^.;]{0,50}(?:output|pwm_out)/.test(sentence)
			&& /(?:one|1|a) (?:pwm )?period|25[67] (?:clock )?cycles/.test(sentence)
			&& !/up to|at most|worst[- ]case|bound|depends|varies|between/.test(sentence)) contradictions.push("fixed-input-latency");
		if (/(?:every|any) (?:input|duty) change/.test(sentence) && /(?:exactly |always )?(?:one|two|\d+) (?:clock )?(?:cycles? )?later|exactly (?:one|two|\d+) clocks?/.test(sentence)
			&& !/up to|at most|worst[- ]case|bound|depends|varies|between/.test(sentence)) contradictions.push("fixed-input-latency");
		if (/output|pwm_out/.test(sentence) && /(?:two|2|three|3) (?:clock )?(?:cycles?|edges?) after captur/.test(sentence)) contradictions.push("wrong-post-capture-latency");
		if (capture.test(sentence) && /(?:every|each) (?:clock )?(?:edge|cycle)|regardless of (?:the )?counter/.test(sentence)
			&& (!boundary.test(sentence) || /regardless/.test(sentence)) && !/does not|doesn't|not (?:on |at )?(?:every|each)/.test(sentence)) contradictions.push("unconditional-capture");
		if (/output|pwm_out/.test(sentence) && /combinational/.test(sentence) && !/not combinational|isn't combinational/.test(sentence)) contradictions.push("unregistered-output");
		if (/(?:output|pwm_out)[^.;]{0,75}(?:changes|updates|reflects|uses)[^.;]{0,65}(?:immediately|(?:same|this) (?:capture |clock )?edge)/.test(sentence)
			&& !/does not|doesn't|cannot|not (?:change|update|reflect|use)/.test(sentence)) contradictions.push("same-edge-new-value");
		if (/duty\s*(?:=|is|of|equals)\s*0/.test(sentence) && /immediately/.test(sentence) && /low|zero|0/.test(sentence)
			&& !/does not|doesn't|not immediately/.test(sentence)) contradictions.push("instant-zero");
	}
	const facts = {
		"conditional-capture": boundary.test(text) && capture.test(text),
		"registered-output-effect": next.test(text) && output.test(text),
		"period-256": /\b256\b|2\s*(?:\*\*|\^)\s*(?:width|8)/i.test(answer),
		"zero-steady-low": /(?:continuously|constantly|always|constant|stays|remains)[^.;]{0,25}(?:low|0)|duty[^.;]{0,40}(?:=|is|of|equals)\s*(?:0|zero)[^.;]{0,100}(?:low|0|off)|never (?:be |go |goes )?true/.test(text),
	};
	return { version: QUESTION_EVALUATOR_VERSION, facts, contradictions: [...new Set(contradictions)], pass: Object.values(facts).every(Boolean) && contradictions.length === 0 && !edited };
}
