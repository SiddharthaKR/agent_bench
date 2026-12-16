/** Local UI labels only. Never pass project contents, model replies or raw tool output here. */
import { ja } from "./ja.ts";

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
