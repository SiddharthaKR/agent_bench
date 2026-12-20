/** Explain one visible SystemVerilog expression, never infer a design requirement or a parameter override.
 * Deliberately narrow: a direct unsigned vector difference compared to an explicitly typed int parameter.
 * Parentheses don't isolate the subtraction from the comparison's width context. */
export function repairWidthHint(source: string, failure: string): string | undefined {
	const mismatch = /\b([a-zA-Z_]\w{0,63})\s+expected\s+([01])\s+(?:observed|got)\s+([01])(?=\s|[.,;)]|$)/.exec(failure);
	if (!mismatch || mismatch[2] === mismatch[3] || source.length > 32_768) return;
	const code = source.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, " ");
	if (/["`\\]|\b(?:generate|function|task|class|package)\b/.test(code) || code.match(/\bmodule\b/g)?.length !== 1) return;
	const assignments = [...code.matchAll(/\bassign\s+(\w+)\s*=\s*\(\s*(\w{1,64})\s*-\s*(\w{1,64})\s*\)\s*(?:>=|<=|==|!=|>|<)\s*(\w{1,64})\s*;/g)]
		.filter(match => match[1] === mismatch[1]);
	if (assignments.length !== 1) return;
	const [, signal, a, b, bound] = assignments[0]!;
	if (a === b || !new RegExp(`\\b(?:localparam|parameter)\\s+int\\s+${bound}\\s*=`).test(code)) return;
	const vectors = [...code.matchAll(/(?:^|;)\s*(?:logic|reg|wire)\s*(\[\s*\w{1,64}\s*:\s*0\s*\])\s*(\w+(?:\s*,\s*\w+)*)\s*(?=;)/gm)]
		.filter(match => {
			const names = match[2]!.split(/\s*,\s*/);
			return names.includes(a!) && names.includes(b!);
		});
	if (vectors.length !== 1) return;
	const range = vectors[0]![1]!.replace(/\s/g, "");
	return `Hint: ${signal} compares unsigned ${a} - ${b} (both ${range}) against int ${bound}. The comparison sizes subtraction to at least 32 bits despite parentheses. If wrap matters, trace ${a} < ${b} at both widths before changing the threshold.`;
}
