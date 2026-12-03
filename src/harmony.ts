/**
 * gpt-oss is trained on OpenAI's Harmony format: reasoning in an "analysis" channel and tool
 * calls as native function calls (`commentary to=functions.NAME ... {json}`). Agent Bench asks
 * for @tool text blocks instead. When a server passes Harmony output through as text, or the
 * model writes its call only in the reasoning, recover the call so the turn does not end.
 */
import { nativeCallText } from "./model.ts";

export type RecoverySource = "harmony-text" | "harmony-final" | "harmony-reasoning" | "reasoning-block";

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

/** A trailing, complete @tool ... @end block with nothing but whitespace after it. */
function trailingToolBlock(reasoning: string): string | undefined {
	const lines = reasoning.replace(/\s+$/, "").split(/\r?\n/);
	if (lines[lines.length - 1]?.trim() !== "@end") return undefined;
	for (let i = lines.length - 2; i >= 0; i--) {
		const t = lines[i]!.trim();
		if (t === "@end") return undefined;
		if (/^@tool\b/.test(t)) return lines.slice(i).join("\n");
	}
	return undefined;
}

export function recoverHarmonyCall(text: string, reasoning: string): { text: string; source?: RecoverySource } {
	if (HAS_TOOL_BLOCK.test(text)) return { text };
	const inText = harmonyCall(text);
	if (inText) {
		const before = text.slice(0, inText.start).replace(HARMONY_TOKEN, " ").replace(/\b(?:assistant|commentary|analysis)\b\s*$/i, "").trim();
		return { text: `${before ? `${before}\n` : ""}${inText.block}`, source: "harmony-text" };
	}
	const final = /<\|channel\|>\s*final\s*<\|message\|>([\s\S]*?)(?:<\|(?:end|return)\|>|$)/.exec(text);
	if (final) return { text: final[1]!.trim(), source: "harmony-final" };
	if (text.trim() !== "") return { text };
	// The visible reply is empty; an empty reply is never accepted as finished, so a call the
	// model clearly ended its reasoning with is the better reading of what it meant to do.
	const inReasoning = harmonyCall(reasoning);
	if (inReasoning && reasoning.slice(inReasoning.end).replace(HARMONY_TOKEN, "").trim() === "") return { text: inReasoning.block, source: "harmony-reasoning" };
	const block = trailingToolBlock(reasoning);
	if (block) return { text: block, source: "reasoning-block" };
	return { text };
}
