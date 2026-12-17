/**
 * Agent Bench asks every model for @tool text blocks (see protocol.ts). Models trained on
 * their own tool-call format sometimes fall back to it, especially as the context grows.
 * This recognises the common native formats and rewrites the first call as an @tool block,
 * so the turn continues instead of stalling or ending with no call.
 */
import { recoverHarmonyCall } from "./harmony.ts";
import { nativeCallText } from "./model.ts";

export type NativeSource = "hermes" | "qwen-xml" | "mistral" | "llama" | "deepseek" | "harmony-text" | "harmony-final" | "harmony-reasoning" | "reasoning-block";

const HAS_TOOL_BLOCK = /^\s*@tool\b/m;

/** The JSON value (object or array) starting at the first `{`/`[` at or after `from`. */
export function jsonAt(text: string, from = 0, opener: "{" | "[" | "any" = "any"): { value: unknown; start: number; end: number } | undefined {
	const re = opener === "{" ? /\{/g : opener === "[" ? /\[/g : /[{[]/g;
	re.lastIndex = from;
	const m = re.exec(text);
	if (!m) return undefined;
	const start = m.index;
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
		else if (c === "{" || c === "[") depth++;
		else if ((c === "}" || c === "]") && --depth === 0) {
			try { return { value: JSON.parse(text.slice(start, i + 1)), start, end: i + 1 }; } catch { return undefined; }
		}
	}
	return undefined;
}

/** {name, arguments|parameters} with an object payload, and nothing else. */
function callObject(value: unknown): { name: string; args: Record<string, unknown> } | undefined {
	if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
	const v = value as Record<string, unknown>;
	const keys = Object.keys(v);
	const payload = v.arguments ?? v.parameters;
	if (typeof v.name !== "string" || !/^[A-Za-z_][\w.-]*$/.test(v.name)) return undefined;
	if (!payload || typeof payload !== "object" || Array.isArray(payload)) return undefined;
	if (keys.some((k) => !["name", "arguments", "parameters", "id", "type"].includes(k))) return undefined;
	return { name: v.name, args: payload as Record<string, unknown> };
}

const block = (name: string, args: Record<string, unknown>) => nativeCallText(name, JSON.stringify(args));
const prose = (text: string) => text.replace(/<\|[a-z_]+\|>/g, "").trim();

function findIn(text: string): { text: string; source: NativeSource } | undefined {
	// Qwen3-Coder: <tool_call><function=NAME><parameter=KEY>value</parameter>...</function></tool_call>
	// Small models drop closing tags: </tool_call> may stand in for </function>, and the next tag for
	// </parameter>. A call with no closing tag at all may be a reply cut off mid-file, so it is not run.
	// Some also close with </NAME> and wrap values as <key>value</key> instead of <parameter=key>.
	const xml = /<function=([A-Za-z_][\w.-]*)>([\s\S]*?)(?:<\/function>|<\/tool_call>|<\/\1>)/.exec(text);
	if (xml) {
		const args: Record<string, unknown> = {};
		for (const p of xml[2]!.matchAll(/<parameter=([A-Za-z_][\w.-]*)>\n?([\s\S]*?)\n?(?:<\/parameter>|(?=<parameter=)|$)/g)) {
			// The format wraps each value in newlines; file text keeps its own final newline.
			const raw = p[2]!;
			args[p[1]!] = raw.includes("\n") || p[1] === "content" ? `${raw}\n` : raw.trim();
		}
		if (Object.keys(args).length === 0) {
			for (const p of xml[2]!.matchAll(/<([A-Za-z_][\w.-]*)>\n?([\s\S]*?)\n?<\/\1>/g)) {
				const raw = p[2]!;
				args[p[1]!] = raw.includes("\n") || p[1] === "content" ? `${raw}\n` : raw.trim();
			}
		}
		const before = prose(text.slice(0, xml.index).replace(/<tool_call>\s*$/, ""));
		return { text: `${before ? `${before}\n` : ""}${block(xml[1]!, args)}`, source: "qwen-xml" };
	}
	// Qwen 2.5/3 and Hermes: <tool_call>{json}</tool_call>
	const hermes = /<tool_call>/.exec(text);
	if (hermes) {
		const json = jsonAt(text, hermes.index, "{");
		const call = json && callObject(json.value);
		if (call) {
			const before = prose(text.slice(0, hermes.index));
			return { text: `${before ? `${before}\n` : ""}${block(call.name, call.args)}`, source: "hermes" };
		}
	}
	// Mistral: [TOOL_CALLS][{...}]  or  [TOOL_CALLS]NAME[ARGS]{...}
	const mistral = /\[TOOL_CALLS\]\s*/.exec(text);
	if (mistral) {
		const after = mistral.index + mistral[0].length;
		const named = /^([A-Za-z_][\w.-]*)\[ARGS\]/.exec(text.slice(after));
		if (named) {
			const json = jsonAt(text, after + named[0].length, "{");
			if (json && json.value && typeof json.value === "object" && !Array.isArray(json.value)) return { text: block(named[1]!, json.value as Record<string, unknown>), source: "mistral" };
		}
		const json = jsonAt(text, after);
		const first = Array.isArray(json?.value) ? json!.value[0] : json?.value;
		const call = callObject(first);
		if (call) return { text: block(call.name, call.args), source: "mistral" };
	}
	// DeepSeek: <｜tool▁call▁begin｜>function<｜tool▁sep｜>NAME ```json {...} ```
	const deepseek = /<｜tool▁call▁begin｜>\s*function\s*<｜tool▁sep｜>\s*([A-Za-z_][\w.-]*)/.exec(text);
	if (deepseek) {
		const json = jsonAt(text, deepseek.index + deepseek[0].length, "{");
		if (json && json.value && typeof json.value === "object" && !Array.isArray(json.value)) return { text: block(deepseek[1]!, json.value as Record<string, unknown>), source: "deepseek" };
	}
	// Llama 3.x: <|python_tag|>{json}, or a reply that is only {"name":..., "parameters"|"arguments": {...}}
	const tag = /<\|python_tag\|>/.exec(text);
	const trimmed = text.trim();
	if (tag || trimmed.startsWith("{")) {
		const json = jsonAt(text, tag ? tag.index : text.indexOf("{"), "{");
		const call = json && callObject(json.value);
		const rest = json ? text.slice(json.end).replace(/<\|[a-z_]+\|>/g, "").trim() : "x";
		if (call && (tag || rest === "")) return { text: block(call.name, call.args), source: "llama" };
	}
	return undefined;
}

export function recoverNativeCall(text: string, reasoning: string): { text: string; source?: NativeSource | `reasoning:${NativeSource}` } {
	if (HAS_TOOL_BLOCK.test(text)) return { text };
	const own = findIn(text);
	if (own) return own;
	const harmony = recoverHarmonyCall(text, reasoning);
	if (harmony.source) return harmony as { text: string; source: NativeSource };
	if (text.trim() !== "") return { text };
	// Empty visible reply: a native call the reasoning ends with is what the model meant to do.
	const inReasoning = findIn(reasoning);
	if (inReasoning) return { text: inReasoning.text.split("\n").filter((l, i, all) => i >= all.findIndex((x) => x.startsWith("@tool"))).join("\n"), source: `reasoning:${inReasoning.source}` };
	return { text };
}
