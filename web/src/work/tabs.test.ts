import { describe, expect, it } from "vitest";
import { activateTab, closeTab, emptyTabs, openTab } from "./tabs.ts";

describe("editor tabs", () => {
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
