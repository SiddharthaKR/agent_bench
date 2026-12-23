/**
 * Daily H3.3 (RFSoC board c6d8-s1 and b711-s3 t08): after an edit to a Python file, name a call like self.transfer(1) where
 * transfer is a @property with a setter in the same class. The call reads the property and calls what it returns, so it
 * never sets the value. Advice only: the edit is kept (Codex CR-10: same class only, read-only properties and docstring
 * text are left alone, and nothing is said about what happens at run time).
 */
export function propertyCallHints(text: string, max = 3): string[] {
	// Triple-quoted strings become blank lines, so line numbers hold and their text is never read as code.
	const source = text.replace(/\r\n?/g, "\n").replace(/("""|''')[\s\S]*?\1/g, (block) => block.replace(/[^\n]/g, " "));
	const lines = source.split("\n");
	const indentOf = (line: string) => line.length - line.trimStart().length;
	// The class each line belongs to: the nearest class line above with a smaller indent.
	const owner: (string | undefined)[] = [];
	const open: { name: string; indent: number }[] = [];
	for (const line of lines) {
		if (line.trim()) {
			while (open.length && indentOf(line) <= open.at(-1)!.indent) open.pop();
		}
		owner.push(open.at(-1)?.name);
		const cls = /^(\s*)class\s+([A-Za-z_]\w*)/.exec(line);
		if (cls) open.push({ name: cls[2]!, indent: cls[1]!.length });
	}
	const getters = new Set<string>(), setters = new Set<string>();
	for (let i = 0; i + 1 < lines.length; i++) {
		const cls = owner[i];
		if (!cls) continue;
		const setter = /^\s*@([A-Za-z_]\w*)\.setter\s*(?:#.*)?$/.exec(lines[i]!);
		if (setter) setters.add(`${cls}.${setter[1]}`);
		if (!/^\s*@property\s*(?:#.*)?$/.test(lines[i]!)) continue;
		const def = /^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/.exec(lines[i + 1]!);
		if (def) getters.add(`${cls}.${def[1]}`);
	}
	const hints: string[] = [];
	lines.forEach((line, i) => {
		const cls = owner[i];
		if (hints.length >= max || !cls) return;
		const code = line.replace(/(["'])(?:\\.|(?!\1).)*\1/g, '""').replace(/#.*$/, "");
		for (const m of code.matchAll(/\bself\.([A-Za-z_]\w*)\s*\(/g)) {
			const key = `${cls}.${m[1]}`;
			if (!getters.has(key) || !setters.has(key)) continue;
			hints.push(`Hint: line ${i + 1} calls self.${m[1]}(...), but ${m[1]} is a @property with a setter in class ${cls}, so the call does not set it: it calls the value the property returns. To set it, write self.${m[1]} = value.`);
			break;
		}
	});
	return hints;
}

/** The hints for a file the edit tools just wrote; none for files that are not Python. */
export function pythonEditHints(rel: string, text: string): string[] {
	return /\.py$/i.test(rel) ? propertyCallHints(text) : [];
}
