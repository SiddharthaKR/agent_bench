/**
 * REL3-A6 K7: a conservative token fingerprint of one SystemVerilog file, used only to recognize a retry that saved a
 * candidate an earlier round already failed with, differing by comments or formatting. Exact hashes stay the identity
 * for provenance, freshness and apply. This never claims semantic equivalence: any token, order or boundary change
 * gives a different fingerprint.
 *
 * Returns undefined, meaning "compare by exact identity only", for compiler directives, pragmas and synthesis
 * comments, anything it cannot lex with confidence (an unterminated string or comment, an unknown character).
 */
const operators = [
	"<<<=", ">>>=", "===", "!==", "==?", "!=?", "<<<", ">>>", "<<=", ">>=", "->>", "|->", "|=>", "<->", "**", "==", "!=", "<=", ">=",
	"&&", "||", "<<", ">>", "+:", "-:", "++", "--", "+=", "-=", "*=", "/=", "%=", "&=", "|=", "^=", "~&", "~|", "~^", "^~", "->", "::", "##", "'{", "(*", "*)",
];
const directiveComment = /\b(?:synthesis|synopsys|pragma|translate_off|translate_on|pragma|cadence|verilator|lint|coverage|parallel_case|full_case|rtl_synthesis|synplify|xilinx|vivado)\b|^\s*(?:ambit|exemplar|leda)\b/i;

export function revisionFingerprint(text: string): string | undefined {
	const tokens: string[] = [];
	let i = 0;
	const n = text.length;
	while (i < n) {
		const c = text[i]!;
		if (/\s/.test(c)) { i++; continue; }
		if (c === "`") return undefined;
		if (c === "/" && text[i + 1] === "/") {
			let end = text.indexOf("\n", i);
			if (end < 0) end = n;
			if (directiveComment.test(text.slice(i + 2, end))) return undefined;
			i = end;
			continue;
		}
		if (c === "/" && text[i + 1] === "*") {
			const end = text.indexOf("*/", i + 2);
			if (end < 0) return undefined;
			if (directiveComment.test(text.slice(i + 2, end))) return undefined;
			i = end + 2;
			continue;
		}
		if (c === '"') {
			let j = i + 1;
			while (j < n && text[j] !== '"') {
				if (text[j] === "\n") return undefined;
				j += text[j] === "\\" ? 2 : 1;
			}
			if (j >= n) return undefined;
			tokens.push(text.slice(i, j + 1));
			i = j + 1;
			continue;
		}
		if (c === "\\") {
			const m = /^\\\S+/.exec(text.slice(i));
			if (!m) return undefined;
			tokens.push(m[0]);
			i += m[0].length;
			continue;
		}
		const rest = text.slice(i, i + 64);
		let m = /^(?:\d[\d_]*)?'[sS]?[bBoOdDhH]\s?[0-9a-fA-FxXzZ_?]+/.exec(rest) ?? /^'[01xXzZ]\b/.exec(rest);
		if (!m) m = /^(?:\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?(?:[munpf]?s)?)/.exec(rest);
		if (!m) m = /^[A-Za-z_$][A-Za-z0-9_$]*/.exec(rest);
		if (m && m[0].length) {
			tokens.push(m[0].replace(/\s/g, ""));
			i += m[0].length;
			continue;
		}
		const op = operators.find(o => text.startsWith(o, i));
		if (op) { tokens.push(op); i += op.length; continue; }
		if (/[()[\]{};,.:?=<>+\-*/%&|^~!@#'$]/.test(c)) { tokens.push(c); i++; continue; }
		return undefined;
	}
	return tokens.join(" ");
}
