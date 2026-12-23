import type { ParsedCall, ParsedReply, ToolHelp } from "./types.ts";

/** Name used when a reply cannot be read as a tool call. */
export const INVALID_CALL = "invalid_call";

/** The problem sent back for a reply with no visible text; counters classify invalid calls by it. */
/** The raw text recorded for an empty reply that stopped at the output limit (typically all reasoning). */
export const EMPTY_AT_LIMIT_RAW = "(empty reply at the output limit)";
/** The targeted retry for a reply that ran out of output tokens before any visible text (REL3-A6). */
export const EMPTY_AT_LIMIT_PROBLEM = "Your reply reached the output limit before any visible answer or tool call, so nothing was run. Do not reason at length: reply now with one complete tool call, or a short final answer.";
/** A tool call cut by the output limit is recorded with this raw suffix. */
export const CUT_OFF_SUFFIX = " call cut off)";
export const EMPTY_REPLY_PROBLEM = "Your reply was empty. Reply with one tool call, or with a short summary if you are finished.";

const FENCE = "```";

function isWord(s: string): boolean {
	if (s.length === 0) return false;
	for (const ch of s) {
		const ok =
			(ch >= "a" && ch <= "z") ||
			(ch >= "A" && ch <= "Z") ||
			(ch >= "0" && ch <= "9") ||
			ch === "_";
		if (!ok) return false;
	}
	return true;
}

/** Three backticks, optionally followed by a language word. */
function isFenceOpener(line: string): boolean {
	const t = line.trim();
	if (!t.startsWith(FENCE)) return false;
	const lang = t.slice(FENCE.length).trim();
	return lang === "" || isWord(lang) || /^[A-Za-z0-9_+#.-]+$/.test(lang);
}

function isFenceCloser(line: string): boolean {
	return line.trim() === FENCE;
}

/** True when the trimmed line is `@tool` followed by nothing, space, tab or colon. */
function isToolLine(line: string): boolean {
	const t = line.trim();
	if (!t.startsWith("@tool")) return false;
	const next = t.charAt(5);
	return next === "" || next === " " || next === "\t" || next === ":";
}

function cleanBody(lines: string[], ended: boolean): string {
	const out = [...lines];
	// Without @end the text usually stops right after a newline; that is the one trailing newline.
	if (!ended && out.length > 0 && out[out.length - 1] === "") out.pop();
	const last = out.length - 1;
	if (out.length >= 2 && isFenceOpener(out[0]!) && isFenceCloser(out[last]!)) {
		// The whole body was wrapped in a fence.
		out.pop();
		out.shift();
	} else if (out.length > 0 && isFenceCloser(out[last]!)) {
		// A stray closing fence left over when @end was cut off.
		out.pop();
	}
	// A --- left at the very end is the model repeating the separator, not file text.
	while (out.length > 0 && out[out.length - 1]!.trim() === "---") out.pop();
	return out.join("\n");
}

/** Argument names a model uses for the file text when it forgets the --- line. */
const BODY_KEYS = new Set(["text", "content", "code", "body", "file"]);

export function parseReply(text: string): ParsedReply {
	const lines = text.replace(/\r\n/g, "\n").split("\n");
	const start = lines.findIndex(isToolLine);
	if (start === -1) return { kind: "final", text: lines.join("\n").trim() };

	const noteLines = lines.slice(0, start);
	while (noteLines.length > 0 && noteLines[noteLines.length - 1]!.trim() === "") noteLines.pop();
	if (noteLines.length > 0 && isFenceOpener(noteLines[noteLines.length - 1]!)) noteLines.pop();
	const notes = noteLines.join("\n").trim();

	let name = lines[start]!.trim().slice("@tool".length).trim();
	if (name.startsWith(":")) name = name.slice(1).trim();
	if (name === "") return { kind: "malformed", notes, problem: "The @tool line has no tool name." };
	if (!isWord(name)) {
		return {
			kind: "malformed",
			notes,
			problem: `"${name}" is not a valid tool name (use letters, digits and _).`,
		};
	}

	const args: Record<string, string> = {};
	let i = start + 1;
	let hasBody = false;
	for (; i < lines.length; i++) {
		const line = lines[i]!;
		const t = line.trim();
		// The tool list writes a body as "then a --- line and <help>"; a small model may copy those words instead of the line.
		const copied = /^then a --- line and\s+(\S.*)$/i.exec(t);
		if (copied) {
			lines[i] = copied[1]!;
			hasBody = true;
			break;
		}
		if (t === "---") {
			hasBody = true;
			i++;
			break;
		}
		// gpt-oss may run straight on after @end ("@endHere is the file..."); what follows is ignored.
		if (t.startsWith("@end")) break;
		if (t === "") continue;
		const colon = line.indexOf(":");
		if (colon === -1) {
			// Small models often drop the colon on a one-word value ("path sim/tb.sv").
			const pair = /^(\w+)[ \t]+(\S+)$/.exec(t);
			if (pair) {
				args[pair[1]!] = pair[2]!;
				continue;
			}
			// ...or before the files list ("files a/tb.sv b/x.sv", Daily H1): only that key, every word a path, so a file body
			// that starts with path-like words keeps its first line; never after path:, which body tools give first (Codex CR-07).
			const list = /^(files)[ \t]+(\S+(?:[ \t]+\S+)+)$/.exec(t);
			if (list && args.path === undefined && list[2]!.split(/[ \t]+/).every((word) => /^[\w.\-/\\]+$/.test(word) && /[/\\]|\.\w+$/.test(word))) {
				args[list[1]!] = list[2]!;
				continue;
			}
			// A file written without the --- line: with @end to close it, what follows is the body (an inline "text:" value starts it).
			if (Object.keys(args).length > 0 && lines.slice(i).some((rest) => rest.trim().startsWith("@end"))) {
				const last = Object.keys(args).at(-1);
				if (last !== undefined && BODY_KEYS.has(last)) {
					const first = args[last]!;
					delete args[last];
					if (first) { lines[i - 1] = first; i--; }
				}
				hasBody = true;
				break;
			}
			return { kind: "malformed", notes, problem: `Line "${t}" is not "key: value".` };
		}
		const key = line.slice(0, colon).trim();
		if (!isWord(key)) {
			return { kind: "malformed", notes, problem: `"${key}" is not a valid argument name.` };
		}
		let value = line.slice(colon + 1).trim();
		// A value that opens a quote it does not close (command: python3 -c "...) runs on to the closing quote.
		while (key === "command" && openQuote(value) && i + 1 < lines.length && !lines[i + 1]!.trim().startsWith("@end")) {
			i++;
			value += `\n${lines[i]!}`;
		}
		args[key] = value;
	}

	const call: ParsedCall = { name, args };
	if (hasBody) {
		const bodyLines: string[] = [];
		let ended = false;
		for (; i < lines.length; i++) {
			if (lines[i]!.trim().startsWith("@end")) {
				ended = true;
				break;
			}
			bodyLines.push(lines[i]!);
		}
		call.body = cleanBody(bodyLines, ended);
	}
	return { kind: "call", notes, call };
}

export function renderCall(call: ParsedCall): string {
	const out = [`@tool ${call.name}`];
	for (const [key, value] of Object.entries(call.args)) out.push(`${key}: ${value}`);
	if (call.body !== undefined) {
		out.push("---");
		out.push(call.body);
	}
	out.push("@end");
	return out.join("\n");
}

export function renderResult(name: string, ok: boolean, text: string): string {
	const head = `@result ${name} ${ok ? "ok" : "error"}`;
	const body = text.trimEnd();
	return body === "" ? head : `${head}\n${body}`;
}

export function renderToolHelp(tools: ToolHelp[]): string {
	// Small models copy the example they are shown, so the examples are this agent's own tools, one without text and
	// one with. A required argument shows its own name, never a sample value: a sample file was copied as a real call
	// (REL3-A6, l-oss10 and l-oss11 reviews read "notes.txt").
	const example = (tool: ToolHelp): string[] => [
		`@tool ${tool.name}`,
		...tool.args.filter((arg) => arg.required).map((arg) => `${arg.name}: <${arg.name}>`),
	];
	const plain = tools.find((tool) => !tool.body);
	const withText = tools.find((tool) => tool.body);
	const out = [
		"To use a tool, reply with one block like the examples, then stop and wait for the result. One tool per reply.",
		"Write the block in your reply itself: not only in your reasoning, and not as a native function call.",
	];
	if (plain) out.push("", ...example(plain), "@end");
	if ([plain, withText].some((tool) => tool?.args.some((arg) => arg.required))) out.push("Replace each <name> with a real value from your task or an earlier result.");
	if (withText) {
		out.push("", "Only a tool that takes text has a --- line, with the text after it:");
		out.push(...example(withText), "---", "first line", "second line", "@end");
		out.push("", "The text after --- is saved exactly as written: no code fence, no escaping.");
	}
	out.push("When you are finished, reply with a short summary and no @tool block.", "", "Tools:");
	for (const tool of tools) {
		out.push(`- ${tool.name}: ${tool.summary}`);
		for (const arg of tool.args) {
			const req = arg.required ? "required" : "optional";
			const type = arg.type === "number" ? "number" : "text";
			out.push(`    ${arg.name} (${req}, ${type}): ${arg.help}`);
		}
		// Not written as "name: help", so the model does not mistake it for a key line.
		if (tool.body) out.push(`    then a --- line and ${tool.body.help}`);
	}
	return out.join("\n");
}

/** True when text leaves a shell-style quote open: an odd count of " or ' outside the other kind (backslash escapes ignored). */
function openQuote(text: string): boolean {
	let quote: string | null = null;
	for (let k = 0; k < text.length; k++) {
		const ch = text[k]!;
		if (ch === "\\" && quote !== "'") { k++; continue; }
		if (quote) { if (ch === quote) quote = null; }
		else if (ch === '"' || ch === "'") quote = ch;
	}
	return quote !== null;
}
