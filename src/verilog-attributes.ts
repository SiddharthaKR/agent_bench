// IL2: Verilog attributes `(* name = "value" *)`, such as Vivado's X_INTERFACE_INFO notes on ports, broke every reader of
// module headers (the bench header reader, the project map, project facts and cloud redaction). This blanks them.

/**
 * Strings, comments and attributes, in source order, so that `(*` inside a string or comment is not an attribute and a
 * string inside an attribute may hold `*)`, `,` or `)`. `@(*)`, `@( * )` and `@ (*)` are sensitivity lists, not attributes.
 */
const PART = /"(?:\\.|[^"\\\n])*"|\/\/[^\n]*|\/\*[\s\S]*?\*\/|(?<!@\s*)\(\*(?!\s*\))(?:"(?:\\.|[^"\\\n])*"|[^"*]|\*(?!\)))*\*\)/g;

/** The text with every attribute replaced by spaces; length and line breaks are kept, so positions stay valid. */
export function blankAttributes(text: string): string {
	return text.replace(PART, (part) => (part.startsWith("(*") ? part.replace(/[^\n]/g, " ") : part));
}
