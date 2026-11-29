import { describe, expect, it } from "vitest";
import { activateTab, closeTab, emptyTabs, isDirty, isImagePath, leavingUnsaved, openTab } from "./tabs.ts";

describe("editor tabs", () => {
	it("replaces the active tab when opening an AI-created file", () => {
		let state = openTab(emptyTabs(), { path: "notes.md", text: "notes", saved: "notes", conflict: false });
		state = openTab(state, { path: "kept.v", text: "rtl", saved: "rtl", conflict: false });
		state = openTab(state, { path: "counter.v", text: "module counter;", saved: "module counter;", conflict: false }, { replaceActive: true });

		expect(state.tabs.map((tab) => tab.path)).toEqual(["notes.md", "counter.v"]);
		expect(state.active).toBe("counter.v");
	});

	it("opens, activates without duplicating, and closes to a neighbor", () => {
		let state = openTab(emptyTabs(), { path: "a.v", text: "1", saved: "1", conflict: false });
		state = openTab(state, { path: "b.v", text: "2", saved: "2", conflict: false });
		state = openTab(state, { path: "c.v", text: "3", saved: "3", conflict: false });
		expect(state.tabs.map((t) => t.path)).toEqual(["a.v", "b.v", "c.v"]);
		expect(state.active).toBe("c.v");

		state = openTab(state, { path: "a.v", text: "1", saved: "1", conflict: false });
		expect(state.tabs.map((t) => t.path)).toEqual(["a.v", "b.v", "c.v"]);
		expect(state.active).toBe("a.v");

		state = activateTab(state, "b.v");
		expect(state.active).toBe("b.v");

		state = closeTab(state, "b.v");
		expect(state.tabs.map((t) => t.path)).toEqual(["a.v", "c.v"]);
		expect(state.active).toBe("c.v");

		state = closeTab(state, "c.v");
		expect(state.active).toBe("a.v");

		state = closeTab(state, "a.v");
		expect(state.tabs).toEqual([]);
		expect(state.active).toBeNull();
	});

	it("closes the oldest saved tab when opening a 13th tab", () => {
		let state = emptyTabs();
		for (let i = 1; i <= 12; i++) {
			const dirty = i === 1;
			state = openTab(state, { path: `f${i}.v`, text: dirty ? "edited" : "ok", saved: "ok", conflict: false });
		}
		expect(state.tabs).toHaveLength(12);
		state = openTab(state, { path: "f13.v", text: "new", saved: "new", conflict: false });
		expect(state.tabs).toHaveLength(12);
		expect(state.tabs.some((t) => t.path === "f1.v")).toBe(true);
		expect(state.tabs.some((t) => t.path === "f2.v")).toBe(false);
		expect(state.active).toBe("f13.v");
	});
});

describe("switching away from a tab", () => {
	const doc = (path: string, text: string, saved = text) => ({ path, text, saved, conflict: false });
	const state = { tabs: [doc("a.v", "edited", "old"), doc("b.v", "same")], active: "a.v" };

	it("names the unsaved tab being left, so it is saved instead of waiting forever", () => {
		expect(leavingUnsaved(state, "b.v")).toBe("a.v");
	});
	it("names nothing when staying, when the tab is saved, or when it has a conflict", () => {
		expect(leavingUnsaved(state, "a.v")).toBeNull();
		expect(leavingUnsaved({ ...state, active: "b.v" }, "a.v")).toBeNull();
		expect(leavingUnsaved({ ...state, tabs: [{ ...state.tabs[0]!, conflict: true }, state.tabs[1]!] }, "b.v")).toBeNull();
	});
});

describe("image preview tabs", () => {
	it("recognizes supported image extensions case-insensitively", () => {
		for (const p of ["plot.png", "dir/photo.JPG", "a.jpeg", "anim.gif", "pic.webp", "wave.SVG"]) {
			expect(isImagePath(p)).toBe(true);
		}
		for (const p of ["rtl.v", "notes.md", "plot.png.txt", "noext", ".svg.bak"]) {
			expect(isImagePath(p)).toBe(false);
		}
	});

	it("never reports preview tabs as dirty or unsaved when leaving", () => {
		const preview = { path: "plot.png", text: "modified", saved: "", conflict: false, kind: "image" as const };
		expect(isDirty(preview)).toBe(false);
		const state = openTab(emptyTabs(), preview);
		expect(leavingUnsaved(state, "other.v")).toBeNull();
	});
});
