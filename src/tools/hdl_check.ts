import { resolveInWorkspace } from "./paths.ts";
import type { ProtectedContext } from "./edit_policy.ts";

/** A small lexical check, not an HDL parser: it only looks at what sits between module-like blocks. */
export interface HdlProblem {
	line: number;
	construct: string;
	kind: "text-outside-module" | "extra-end" | "unclosed" | "mismatched-end" | "empty";
	detail: string;
}

const OPEN: Record<string, string> = {
	module: "endmodule", macromodule: "endmodule", interface: "endinterface", package: "endpackage",
	program: "endprogram", primitive: "endprimitive", config: "endconfig",
};
const CLOSERS = new Set(Object.values(OPEN));
/** Statements that may stand alone between blocks; each runs to the next semicolon. */
const FILE_LEVEL = new Set(["import", "timeunit", "timeprecision"]);

/** Replace comments and string literals with spaces, keeping line breaks so line numbers stay right. */
export function blank(text: string): string {
	return text.replace(/\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|"(?:\\[\s\S]|[^"\\\n])*"?/g, (m) => m.replace(/[^\n]/g, " "));
}

const shown = (s: string) => s.trim().replace(/\s+/g, " ").replace(/"/g, "'").slice(0, 60);

/** Returns the first problem, or undefined when the text is only blocks, directives and comments. */
export function checkHdlStructure(source: string): HdlProblem | undefined {
	const text = blank(source.replace(/\r\n?/g, "\n"));
	const lineOf = (index: number) => text.slice(0, index).split("\n").length;
	const lineText = (line: number) => shown(source.replace(/\r\n?/g, "\n").split("\n")[line - 1] ?? "");
	if (text.trim() === "") return { line: 1, construct: "(empty file)", kind: "empty", detail: "The file has no module." };

	const token = /`[A-Za-z_]\w*|\(\*|[A-Za-z_$][\w$]*|[^\s]/g;
	let open: { word: string; end: string; line: number } | undefined;
	let match: RegExpExecArray | null;
	while ((match = token.exec(text))) {
		const word = match[0];
		const at = lineOf(match.index);
		if (open) {
			if (CLOSERS.has(word)) {
				if (word !== open.end) return { line: at, construct: word, kind: "mismatched-end", detail: `${word} closes nothing: the open ${open.word} (line ${open.line}) needs ${open.end}.` };
				open = undefined;
				labelAfter(text, token);
			} else if (word === "module" || word === "macromodule") {
				// A new module header before the last endmodule means a terminator is missing (nested modules are not supported here).
				if (open.end === "endmodule") return { line: at, construct: lineText(at), kind: "unclosed", detail: `module started before ${open.end} for the module on line ${open.line}.` };
			}
			continue;
		}
		if (word.startsWith("`")) { skipDirective(text, token); continue; }
		if (word === "(*") { const close = text.indexOf("*)", token.lastIndex); token.lastIndex = close < 0 ? text.length : close + 2; continue; }
		if (OPEN[word]) { open = { word, end: OPEN[word]!, line: at }; continue; }
		if (CLOSERS.has(word)) return { line: at, construct: word, kind: "extra-end", detail: `${word} has no matching ${word.replace(/^end/, "")}; a duplicate terminator is not allowed.` };
		if (FILE_LEVEL.has(word)) { const semi = text.indexOf(";", token.lastIndex); token.lastIndex = semi < 0 ? text.length : semi + 1; continue; }
		return { line: at, construct: lineText(at), kind: "text-outside-module", detail: "Text outside any module. Only comments, compiler directives, package, interface and module blocks may sit between modules." };
	}
	if (open) return { line: open.line, construct: open.word, kind: "unclosed", detail: `${open.word} has no ${open.end}.` };
	return undefined;
}

/** Skips an optional `: label` after an end keyword. */
function labelAfter(text: string, token: RegExp): void {
	const m = /^\s*:\s*[A-Za-z_$][\w$]*/.exec(text.slice(token.lastIndex));
	if (m) token.lastIndex += m[0].length;
}

/** A directive ends at the end of its line unless the line ends in a backslash. */
function skipDirective(text: string, token: RegExp): void {
	let at = token.lastIndex;
	for (;;) {
		const nl = text.indexOf("\n", at);
		if (nl < 0) { token.lastIndex = text.length; return; }
		if (!/\\[ \t]*$/.test(text.slice(at, nl))) { token.lastIndex = nl; return; }
		at = nl + 1;
	}
}

const fold = (value: string) => process.platform === "win32" ? value.toLowerCase() : value;

/** A complete HDL output is a factory-owned .v/.sv file: the model writes the whole design, so the whole file must be well formed. */
export function isCompleteHdlOutput(rel: string, ctx: ProtectedContext): boolean {
	if (!/\.(?:v|sv)$/i.test(rel) || !ctx.factoryOutputs) return false;
	return ctx.factoryOutputs.some((name) => fold(name.replace(/\\/g, "/")) === fold(rel));
}

/** Refusal text for proposed file contents, or undefined when they may be saved. Nothing is changed or stripped. */
export function hdlContentRefusal(path: string, proposed: string, ctx: ProtectedContext, how: "write_file" | "replace_lines" | "edit_text" = "write_file"): string | undefined {
	const resolved = resolveInWorkspace(ctx.workspace, path);
	if (!resolved.ok || !isCompleteHdlOutput(resolved.rel, ctx)) return undefined;
	const problem = checkHdlStructure(proposed);
	if (!problem) return undefined;
	const next = how === "edit_text"
		? `Read ${resolved.rel}, then send an edit_text that keeps every module inside module ... endmodule, or rewrite the whole file with write_file.`
		: how === "replace_lines"
		? `Read ${resolved.rel}, then send a replace_lines range that keeps every module inside module ... endmodule, or rewrite the whole file with write_file.`
		: `Send the complete file again with write_file: only module ... endmodule blocks, directives and comments, with no explanation text and one endmodule per module.`;
	return `Refused: ${resolved.rel} was not changed. Structure problem (${problem.kind}) at line ${problem.line}: "${problem.construct}". ${problem.detail} ${next}`;
}
