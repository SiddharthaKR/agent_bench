import { EditorState, type Extension } from "@codemirror/state";
import { keymap } from "@codemirror/view";
import { highlightSelectionMatches, search, searchKeymap } from "@codemirror/search";
import { uiLanguage, type UiLanguage } from "../i18n.ts";

/** CodeMirror's own search panel and screen-reader texts, keyed by the English phrase it uses. */
export const jaSearchPhrases: Record<string, string> = {
	"Find": "検索",
	"Replace": "置換",
	"next": "次へ",
	"previous": "前へ",
	"all": "すべて",
	"match case": "大文字と小文字を区別",
	"regexp": "正規表現",
	"by word": "単語単位",
	"replace": "置換",
	"replace all": "すべて置換",
	"close": "閉じる",
	"current match": "現在の一致",
	"on line": "行",
	"replaced match on line $": "$ 行目の一致を置換しました",
	"replaced $ matches": "$ 件の一致を置換しました",
	"Go to line": "行へ移動",
	"go": "移動",
};

/** Ctrl+F opens find and replace, F3/Ctrl+G next match, Ctrl+Alt+G go to line, Esc closes; other matches of the selection are highlighted. */
export function editorSearch(language: UiLanguage = uiLanguage): Extension[] {
	return [
		search({ top: true }),
		highlightSelectionMatches(),
		keymap.of(searchKeymap),
		...(language === "ja" ? [EditorState.phrases.of(jaSearchPhrases)] : []),
	];
}
