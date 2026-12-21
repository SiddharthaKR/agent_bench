/** Local UI labels only. Never pass project contents, model replies or raw tool output here. */
import { ja } from "./ja.ts";
import { jaAgentText } from "./ja-agents.ts";

export type UiLanguage = "en" | "ja";
export function readUiLanguage(search: string): UiLanguage {
	return new URLSearchParams(search).get("lang") === "ja" ? "ja" : "en";
}
export const uiLanguage = readUiLanguage(typeof window === "undefined" ? "" : window.location?.search ?? "");
export const japanese = uiLanguage === "ja";

export function t(text: string, language: UiLanguage = uiLanguage): string {
	return language === "ja" ? ja[text] ?? text : text;
}

/** App messages that carry a path or number: exact dictionary entries first, then these patterns. Anything else stays verbatim. */
const jaMessages: readonly [RegExp, string | ((...groups: string[]) => string)][] = [
	[/^Restored files to turn (\d+): (\d+) files?(?: \(kept (\d+) conflicted\))?$/, (_all, turn, count, kept) => `ターン ${turn} の時点にファイルを復元しました：${count} 件${kept ? `（競合した ${kept} 件は保持）` : ""}`],
	[/^Restored chat to turn (\d+)$/, "ターン $1 の時点にチャットを復元しました"],
	[/^The folder (.+) does not exist\. Choose another folder in the Files panel\.$/s, "フォルダー $1 が見つかりません。別のフォルダーを選んでください。"],
	[/^The folder (.+) does not exist\.$/s, "フォルダー $1 が見つかりません。"],
	[/^(.+) no longer exists, so the app opened (.+) instead\.$/s, "$1 が見つからないため、$2 を開きました。"],
];
export function tMessage(text: string, language: UiLanguage = uiLanguage): string {
	if (language !== "ja") return text;
	if (ja[text]) return ja[text];
	for (const [pattern, template] of jaMessages) if (pattern.test(text)) return typeof template === "string" ? text.replace(pattern, template) : text.replace(pattern, template);
	return text;
}

export function localizedView(view: string, language: UiLanguage = uiLanguage): string {
	return language === "ja" && !["work", "agents", "trace"].includes(view) ? "work" : view;
}

/** Japanese display names for shipped agents; a renamed agent keeps its own name. */
const jaAgentNames: Readonly<Record<string, readonly [string, string]>> = { general: ["General", "汎用エージェント"], fpga: ["FPGA agent", "FPGA エージェント"] };
export function agentText(text: string, language: UiLanguage = uiLanguage): string {
	return language === "ja" ? jaAgentText[text] ?? text : text;
}
/** A shipped agent's Japanese name from its English display name (traces store the name, not the id). */
export function agentNameText(name: string, language: UiLanguage = uiLanguage): string {
	const known = language === "ja" ? Object.values(jaAgentNames).find(([english]) => english === name) : undefined;
	return known?.[1] ?? name;
}
export function agentName(agent: { id: string; name: string }, language: UiLanguage = uiLanguage): string {
	const known = jaAgentNames[agent.id];
	return language === "ja" && known?.[0] === agent.name ? known[1] : agent.name;
}
