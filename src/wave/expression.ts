type State = Map<string, string>;
type Operand = (current: State, previous: State) => bigint | undefined;

export function expression(source: string) {
	const pattern = /\s*(0x[\da-f]+|'h[\da-f]+|'b[01]+|\d+|[a-z_$][\w.$]*|==|!=|<=|>=|&&|\|\||[!<>()])/iy;
	let at = 0, token = "", position = 0;
	const names = new Set<string>();
	function fail(): never { throw Error("Invalid expression at position " + (position + 1)); }
	function next() {
		while (/\s/.test(source[at] ?? "")) at++;
		position = at;
		if (at === source.length) { token = ""; return; }
		pattern.lastIndex = at;
		const match = pattern.exec(source);
		if (!match) fail();
		token = match[1]!; at = pattern.lastIndex;
	}
	function take(s: string) { if (token !== s) return false; next(); return true; }
	function raw(name: string, state: State) {
		const bits = state.get(name) ?? "x";
		return /^[01]+$/.test(bits) ? BigInt("0b" + bits) : undefined;
	}
	function atom(): Operand {
		if (take("!")) { const child = atom(); return (c, p) => { const v = child(c, p); return v === undefined ? undefined : BigInt(!v); }; }
		if (take("(")) { const e = parse(1); if (!take(")")) fail(); return e; }
		const word = token;
		if (/^(?:\d|')/.test(word)) { next(); const n = BigInt(word.replace(/^'h/i, "0x").replace(/^'b/i, "0b")); return () => n; }
		if (!/^[a-z_$]/i.test(word)) fail();
		next();
		if (["isx", "rose", "fell"].includes(word) && take("(")) {
			const name = token;
			if (!/^[a-z_$]/i.test(name)) fail();
			names.add(name); next(); if (!take(")")) fail();
			return (c, p) => {
				const now = raw(name, c), before = raw(name, p);
				if (word === "isx") return BigInt(now === undefined);
				return BigInt(word === "rose" ? before === 0n && now === 1n : before === 1n && now === 0n);
			};
		}
		names.add(word); return c => raw(word, c);
	}
	const precedence: Record<string, number> = { "||": 1, "&&": 2, "==": 3, "!=": 3, "<": 4, ">": 4, "<=": 4, ">=": 4 };
	function parse(min: number): Operand {
		let left = atom();
		while ((precedence[token] ?? 0) >= min) {
			const op = token, prev = left; next(); const right = parse(precedence[op]! + 1);
			left = (c, p) => {
				const a = prev(c, p), b = right(c, p);
				if (op === "&&" && (a === 0n || b === 0n)) return 0n;
				if (op === "||" && (a || b)) return 1n;
				if (a === undefined || b === undefined) return undefined;
				switch (op) {
					case "==": return BigInt(a === b); case "!=": return BigInt(a !== b);
					case "<": return BigInt(a < b); case ">": return BigInt(a > b);
					case "<=": return BigInt(a <= b); case ">=": return BigInt(a >= b);
					case "&&": return BigInt(Boolean(a && b)); default: return BigInt(Boolean(a || b));
				}
			};
		}
		return left;
	}
	next(); const evaluate = parse(1); if (token) fail();
	return { names: [...names], evaluate };
}

