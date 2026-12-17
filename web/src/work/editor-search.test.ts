import { describe, expect, it } from "vitest";
import { EditorState } from "@codemirror/state";
import { searchKeymap } from "@codemirror/search";
import { editorSearch, jaSearchPhrases } from "./editor-search.ts";

describe("editor search", () => {
	it("binds Ctrl+F to the find and replace panel", () => {
		const keys = searchKeymap.map((binding) => binding.key);
		expect(keys).toContain("Mod-f");
		expect(keys).toContain("F3");
		expect(editorSearch("en").length).toBeGreaterThanOrEqual(3);
	});

	it("keeps the English panel labels in the English edition", () => {
		const state = EditorState.create({ extensions: editorSearch("en") });
		expect(state.phrase("Find")).toBe("Find");
		expect(state.phrase("replace all")).toBe("replace all");
	});

	it("shows Japanese panel labels in the Japanese edition", () => {
		const state = EditorState.create({ extensions: editorSearch("ja") });
		expect(state.phrase("Find")).toBe("検索");
		expect(state.phrase("replace all")).toBe("すべて置換");
		expect(state.phrase("replaced $ matches", 3)).toBe("3 件の一致を置換しました");
		for (const [english, japanese] of Object.entries(jaSearchPhrases)) expect(japanese, english).not.toBe(english);
	});
});
