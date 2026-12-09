// Compiler error -> one-line fix hint.
//
// These are Agent Bench's built-in compile rules (library/errors/compile-*.json),
// with the wording unchanged. A hint is only added when the compiler message
// matches, so the model gets a concrete next step instead of a raw error.

const RULES = [
  { id: "not-a-valid-lvalue", message: /is not a valid l-value/,
    fix: "only a reg can be assigned in an always block; a wire needs assign." },
  { id: "unable-to-bind", message: /Unable to bind wire\/reg\/memory/,
    fix: "this name is not declared in this module." },
  { id: "assignment-lvalue-syntax", message: /Syntax in assignment statement l-value/,
    fix: "check the line above for a missing semicolon or end." },
  { id: "concat-indefinite-width", message: /concatenation operand.*has indefinite width/,
    fix: "inside { } every constant needs a size, for example 4'd14, not 14 or 'sd14." },
  { id: "negative-sized-literal", message: /syntax error/, line: /\d+\s*'s?[dh]\s*-/,
    fix: "a sized constant cannot contain a minus sign. Write the value as a plain signed decimal, for example -8192." },
  { id: "declaration-in-always", message: /syntax error/, line: /^\s*(?:localparam|parameter|wire|reg|integer|genvar)\b/, insideAlways: true,
    fix: "declare localparam, parameter, wire, reg and integer at module level, before the always block." },
  { id: "include-not-found", message: /Include file .+ not found/,
    fix: "do not use `include; write one self-contained module." },
];

// Icarus prints "file:line: error: message". Returns [{ line, message }].
export function parseDiagnostics(log) {
  return [...log.matchAll(/^[^\r\n]*?:(\d+):\s*(?:error:\s*)?([^\r\n]+)$/gm)]
    .map(([, line, message]) => ({ line: Number(line), message: message.trim() }));
}

export function hintsFor(log, source, max = 2) {
  const lines = source.split(/\r?\n/);
  const hints = [];
  for (const { line, message } of parseDiagnostics(log)) {
    const text = lines[line - 1] ?? "";
    const before = lines.slice(0, line - 1).join("\n");
    const rule = RULES.find(r => r.message.test(message)
      && (!r.line || r.line.test(text))
      && (!r.insideAlways || /\balways\b/.test(before)));
    if (rule && !hints.includes(rule.fix)) hints.push(rule.fix);
    if (hints.length >= max) break;
  }
  return hints;
}
