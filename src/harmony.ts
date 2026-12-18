/**
 * gpt-oss is trained on OpenAI's Harmony format: reasoning in an "analysis" channel and tool
 * calls as native function calls (`commentary to=functions.NAME ... {json}`). Agent Bench asks
 * for @tool text blocks instead. When a server passes Harmony output through as visible text,
 * recover the call so the turn does not end. The reasoning (analysis channel) is never read for calls.
 */
import { nativeCallText } from "./model.ts";

export type RecoverySource = "harmony-text" | "harmony-final";

const HARMONY_CALL = /to=functions\.([A-Za-z_][\w.-]*)/;
const HARMONY_TOKEN = /<\|[a-z_]+\|>/g;
const HAS_TOOL_BLOCK = /^\s*@tool\b/m;

/** The first complete JSON object starting at or after `from`, read with string awareness. */
function jsonObjectAfter(text: string, from: number): { json: string; end: number } | undefined {
	const start = text.indexOf("{", from);
	if (start < 0) return undefined;
	let depth = 0;
	let inString = false;
	for (let i = start; i < text.length; i++) {
		const c = text[i]!;
		if (inString) {
			if (c === "\\") i++;
			else if (c === "\"") inString = false;
			continue;
		}
		if (c === "\"") inString = true;
		else if (c === "{") depth++;
		else if (c === "}" && --depth === 0) {
			const json = text.slice(start, i + 1);
			try { JSON.parse(json); return { json, end: i + 1 }; } catch { return undefined; }
		}
	}
	return undefined;
}

function harmonyCall(text: string): { block: string; start: number; end: number } | undefined {
	const match = HARMONY_CALL.exec(text);
	if (!match) return undefined;
	const args = jsonObjectAfter(text, match.index + match[0].length);
	if (!args) return undefined;
	return { block: nativeCallText(match[1]!, args.json), start: match.index, end: args.end };
}

export function recoverHarmonyCall(text: string): { text: string; source?: RecoverySource } {
	if (HAS_TOOL_BLOCK.test(text)) return { text };
	const inText = harmonyCall(text);
	if (inText) {
		const before = text.slice(0, inText.start).replace(HARMONY_TOKEN, " ").replace(/\b(?:assistant|commentary|analysis)\b\s*$/i, "").trim();
		return { text: `${before ? `${before}\n` : ""}${inText.block}`, source: "harmony-text" };
	}
	const final = /<\|channel\|>\s*final\s*<\|message\|>([\s\S]*?)(?:<\|(?:end|return)\|>|$)/.exec(text);
	if (final) return { text: final[1]!.trim(), source: "harmony-final" };
	return { text };
}
