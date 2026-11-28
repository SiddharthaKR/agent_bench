// Parses and evaluates signal condition expressions for wave_find.
//
// Grammar (lowest to highest precedence):
//   expr     := or_expr
//   or_expr  := and_expr ( "||" and_expr )*
//   and_expr := eq_expr  ( "&&" eq_expr )*
//   eq_expr  := rel_expr ( ("==" | "!=") rel_expr )*
//   rel_expr := atom     ( ("<" | ">" | "<=" | ">=") atom )*
//   atom     := "!" atom
//             | "(" expr ")"
//             | ("isx" | "rose" | "fell") "(" signal ")"
//             | literal    (decimal, 0x..., 'h..., 'b...)
//             | signal

type SignalState = Map<string, string>;
type Operand = (current: SignalState, previous: SignalState) => bigint | undefined;

const TOKEN_PATTERN = /\s*(0x[\da-f]+|'h[\da-f]+|'b[01]+|\d+|[a-z_$][\w.$]*|==|!=|<=|>=|&&|\|\||[!<>()])/iy;
const PRECEDENCE: Record<string, number> = {
	"||": 1,
	"&&": 2,
	"==": 3,
	"!=": 3,
	"<": 4,
	">": 4,
	"<=": 4,
	">=": 4,
};

function readSignalValue(name: string, state: SignalState): bigint | undefined {
	const bits = state.get(name) ?? "x";
	return /^[01]+$/.test(bits) ? BigInt("0b" + bits) : undefined;
}

function applyBinaryOp(op: string, a: bigint | undefined, b: bigint | undefined): bigint | undefined {
	// Three-valued logic: false && x == 0, true || x == 1, otherwise unknown yields undefined.
	if (op === "&&" && (a === 0n || b === 0n)) return 0n;
	if (op === "||" && (a || b)) return 1n;
	if (a === undefined || b === undefined) return undefined;
	switch (op) {
		case "==": return BigInt(a === b);
		case "!=": return BigInt(a !== b);
		case "<": return BigInt(a < b);
		case ">": return BigInt(a > b);
		case "<=": return BigInt(a <= b);
		case ">=": return BigInt(a >= b);
		case "&&": return BigInt(Boolean(a && b));
		default: return BigInt(Boolean(a || b));
	}
}

function createLexer(source: string) {
	let at = 0;
	let token = "";
	let position = 0;

	function fail(): never {
		throw Error("Invalid expression at position " + (position + 1));
	}

	function next(): void {
		while (/\s/.test(source[at] ?? "")) at++;
		position = at;
		if (at === source.length) {
			token = "";
			return;
		}
		TOKEN_PATTERN.lastIndex = at;
		const match = TOKEN_PATTERN.exec(source);
		if (!match) fail();
		token = match[1]!;
		at = TOKEN_PATTERN.lastIndex;
	}

	function take(expected: string): boolean {
		if (token !== expected) return false;
		next();
		return true;
	}

	next();
	return { current: () => token, next, take, fail };
}

/** Compile a condition string into a list of referenced signal names and an evaluator. */
export function parseCondition(source: string): { names: string[]; evaluate: Operand } {
	const lexer = createLexer(source);
	const names = new Set<string>();

	function parseBuiltin(func: string): Operand {
		const signalName = lexer.current();
		if (!/^[a-z_$]/i.test(signalName)) lexer.fail();
		names.add(signalName);
		lexer.next();
		if (!lexer.take(")")) lexer.fail();
		return (current, previous) => {
			const now = readSignalValue(signalName, current);
			const before = readSignalValue(signalName, previous);
			if (func === "isx") return BigInt(now === undefined);
			return BigInt(func === "rose" ? before === 0n && now === 1n : before === 1n && now === 0n);
		};
	}

	function parseAtom(): Operand {
		if (lexer.take("!")) {
			const child = parseAtom();
			return (current, previous) => {
				const value = child(current, previous);
				return value === undefined ? undefined : BigInt(!value);
			};
		}
		if (lexer.take("(")) {
			const inner = parseBinary(1);
			if (!lexer.take(")")) lexer.fail();
			return inner;
		}
		const word = lexer.current();
		if (/^(?:\d|')/.test(word)) {
			lexer.next();
			const literal = BigInt(word.replace(/^'h/i, "0x").replace(/^'b/i, "0b"));
			return () => literal;
		}
		if (!/^[a-z_$]/i.test(word)) lexer.fail();
		lexer.next();
		if (["isx", "rose", "fell"].includes(word) && lexer.take("(")) {
			return parseBuiltin(word);
		}
		names.add(word);
		return current => readSignalValue(word, current);
	}

	function parseBinary(minPrecedence: number): Operand {
		let left = parseAtom();
		while ((PRECEDENCE[lexer.current()] ?? 0) >= minPrecedence) {
			const op = lexer.current();
			const prev = left;
			lexer.next();
			const right = parseBinary(PRECEDENCE[op]! + 1);
			left = (current, previous) => applyBinaryOp(op, prev(current, previous), right(current, previous));
		}
		return left;
	}

	const evaluate = parseBinary(1);
	if (lexer.current()) lexer.fail();
	return { names: [...names], evaluate };
}
