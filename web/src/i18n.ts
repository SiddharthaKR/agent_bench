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
	[/^"(.+)" is not a valid document name\. Use a plain file name such as notes\.md\.$/s, "「$1」はドキュメント名として使えません。notes.md のような通常のファイル名にしてください。"],
	[/^"(.+)" is not a text document\. Use one of: (.+)\.$/s, "「$1」はテキストのドキュメントではありません。使える拡張子: $2"],
	[/^"(.+)" is larger than 1 MB\. Split it into smaller documents\.$/s, "「$1」は 1 MB を超えています。小さなドキュメントに分けてください。"],
	[/^"(.+)" is not a text file\.$/s, "「$1」はテキストファイルではありません。"],
	[/^No document named "(.+)"\.$/s, "「$1」というドキュメントはありません。"],
	[/^"(.+)" is not an agent name\.$/s, "「$1」はエージェント名ではありません。"],
	[/^Give a document name and a list of agents\.$/s, "ドキュメント名とエージェントの一覧を指定してください。"],
	[/^No model server named "(.+)" in config\.json\.$/s, "config.json に「$1」というモデルサーバーはありません。"],
	[/^"(.+)" is a PDF\. Upload the PDF file; its text cannot be edited here\.$/s, "「$1」は PDF です。PDF ファイルをアップロードしてください。ここでは本文を編集できません。"],
	[/^"(.+)" is not a PDF\.$/s, "「$1」は PDF ではありません。"],
	[/^"(.+)" is larger than 20 MB\. Split it into smaller documents\.$/s, "「$1」は 20 MB を超えています。小さなドキュメントに分けてください。"],
	[/^"(.+)" could not be read as a PDF\.$/s, "「$1」を PDF として読み取れませんでした。"],
	[/^"(.+)" has no text to search\. It may be scanned images\.$/s, "「$1」には検索できる文字がありません。スキャンした画像の可能性があります。"],
	[/^The embedding server (.+) could not be reached\.$/s, "埋め込みサーバー $1 に接続できませんでした。"],
	[/^The embedding server (.+) refused model (.+) \(HTTP (\d+)\)\. Choose an embedding model\.$/s, "埋め込みサーバー $1 がモデル $2 を拒否しました（HTTP $3）。埋め込みモデルを選んでください。"],
	[/^Model (.+) did not return embeddings\. Choose an embedding model\.$/s, "モデル $1 は埋め込みを返しませんでした。埋め込みモデルを選んでください。"],
	[/^Model (.+) returned vectors of different lengths\.$/s, "モデル $1 が長さの異なるベクトルを返しました。"],
	[/^Unknown knowledge setting\.$/s, "不明なナレッジ設定です。"],
	[/^Choose an embedding model, or turn embedding search off\.$/s, "埋め込みモデルを選ぶか、埋め込み検索をオフにしてください。"],
	[/^Choose an embedding model first\.$/s, "先に埋め込みモデルを選んでください。"],
	[/^No document is embedded with (.+) yet\.$/s, "$1 で埋め込まれたドキュメントはまだありません。"],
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
