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

export function localizedView(view: string, language: UiLanguage = uiLanguage): string {
	return language === "ja" && !["work", "agents", "trace"].includes(view) ? "work" : view;
}

/** Japanese display names for shipped agents; a renamed agent keeps its own name. */
const jaAgentNames: Readonly<Record<string, readonly [string, string]>> = { general: ["General", "汎用エージェント"], fpga: ["FPGA agent", "FPGA エージェント"] };
export function agentText(text: string, language: UiLanguage = uiLanguage): string {
	return language === "ja" ? jaAgentText[text] ?? text : text;
}
export function agentName(agent: { id: string; name: string }, language: UiLanguage = uiLanguage): string {
	const known = jaAgentNames[agent.id];
	return language === "ja" && known?.[0] === agent.name ? known[1] : agent.name;
}
