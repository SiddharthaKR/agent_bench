/**
 * Codex review of t08 (493466b-s1): after 7 failed or blocked edits, replace_lines 55–63 on receiver.py removed a
 * property getter and half of its setter, leaving an `else:` with no `if` (the file no longer imports). No Python
 * parser is installed with the harness and running an interpreter would add an execution path, so this reads the
 * text only, for two block shapes a line-range edit breaks: a decorator not followed by def/class, and an else/elif/
 * except/finally clause with no matching statement at its indent. Only a defect the edit adds is refused: the count
 * after the edit is compared with the count before, so a file that already had one is not blamed. Strings (triple
 * and single quoted) and comments are blanked first. This is not a full syntax check.
 */

interface Defect { line: number; text: string; kind: "decorator" | "clause" }

const CLAUSE_OWNERS: Record<string, RegExp> = {
	else: /^(?:if|elif|for|while|try|except|async\s+for)\b/,
	elif: /^(?:if|elif)\b/,
	except: /^(?:try|except)\b/,
	finally: /^(?:try|except|else)\b/,
};

/** Code with strings and comments blanked, line numbers kept: one left-to-right scan, as a tokenizer reads it. */
function code(text: string): string[] {
	const src = text.replace(/\r\n?/g, "\n");
	let out = "";
	let i = 0;
	const blankTo = (end: number) => { out += src.slice(i, end).replace(/[^\n]/g, " "); i = end; };
	while (i < src.length) {
		const ch = src[i]!;
		if (ch === "#") { const nl = src.indexOf("\n", i); blankTo(nl === -1 ? src.length : nl); continue; }
		if (ch === "'" || ch === '"') {
			const triple = src.startsWith(ch.repeat(3), i);
			const quote = triple ? ch.repeat(3) : ch;
			let j = i + quote.length;
			while (j < src.length) {
				if (src[j] === "\\") { j += 2; continue; }
				if (src.startsWith(quote, j)) { j += quote.length; break; }
				if (!triple && src[j] === "\n") break;
				j++;
			}
			blankTo(Math.min(j, src.length));
			continue;
		}
		out += ch;
		i++;
	}
	return out.split("\n");
}

export function pythonDefects(text: string): Defect[] {
	const physical = code(text);
	const original = text.replace(/\r\n?/g, "\n").split("\n");
	// Logical lines: a line inside open brackets or after a backslash continues the one before it.
	const lines: { at: number; indent: number; text: string }[] = [];
	let depth = 0, continued = false;
	physical.forEach((line, i) => {
		const start = depth > 0 || continued;
		if (start && lines.length) lines.at(-1)!.text += ` ${line.trim()}`;
		else if (line.trim()) lines.push({ at: i, indent: line.length - line.trimStart().length, text: line.trim() });
		for (const ch of line) depth = Math.max(0, depth + (ch === "(" || ch === "[" || ch === "{" ? 1 : ch === ")" || ch === "]" || ch === "}" ? -1 : 0));
		continued = /\\\s*$/.test(line);
	});
	const defects: Defect[] = [];
	lines.forEach((line, k) => {
		const t = line.text;
		if (/^@[A-Za-z_][\w.]*\s*(?:\(.*\))?$/.test(t)) {
			const next = lines[k + 1];
			if (!next || next.indent !== line.indent || !/^(?:@|def\b|async\s+def\b|class\b)/.test(next.text)) defects.push({ line: line.at + 1, text: original[line.at]!.trim(), kind: "decorator" });
			return;
		}
		const clause = /^(else|elif|except|finally)\b/.exec(t)?.[1];
		if (!clause) return;
		// The statement this clause continues: the nearest logical line above at the same indent, skipping deeper ones.
		let owner: string | undefined;
		for (let j = k - 1; j >= 0; j--) {
			if (lines[j]!.indent > line.indent) continue;
			if (lines[j]!.indent === line.indent) owner = lines[j]!.text;
			break;
		}
		if (!owner || !CLAUSE_OWNERS[clause]!.test(owner)) defects.push({ line: line.at + 1, text: original[line.at]!.trim(), kind: "clause" });
	});
	return defects;
}

/** A refusal when the planned text of a .py file has more block defects than its current text, else undefined. */
export function pythonStructureRefusal(planned: { path: string; before: string; after: string; isNew: boolean }, ja: boolean): string | undefined {
	if (planned.isNew || !/\.py$/i.test(planned.path) || planned.before === planned.after) return undefined;
	const before = pythonDefects(planned.before);
	const after = pythonDefects(planned.after);
	if (after.length <= before.length) return undefined;
	const known = new Set(before.map((d) => `${d.kind}:${d.text}`));
	const added = after.find((d) => !known.has(`${d.kind}:${d.text}`)) ?? after[0]!;
	const what = added.kind === "decorator"
		? (ja ? `${added.line} 行目の ${added.text} の後に def や class がありません` : `line ${added.line}, ${added.text}, would no longer be followed by a def or class`)
		: (ja ? `${added.line} 行目の ${added.text} に対応する文 (if、try など) が同じインデントにありません` : `line ${added.line}, ${added.text}, would have no matching if, for, while or try at its indent`);
	return ja
		? `${planned.path} は書き込みませんでした: この変更の後、${what}。ファイルが壊れます。前後の行を読み、デコレーター・def・本体をまとめた完全なブロック単位で置き換えてください。`
		: `Nothing was written to ${planned.path}: after this change, ${what}, so the file would be broken. Read the lines around it and replace whole blocks (decorator, def and body together).`;
}
