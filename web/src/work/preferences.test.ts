import { expect, it } from "vitest";
import { panelSize, rememberedSession } from "./preferences.ts";

it("clamps saved widths and restores panel defaults for missing or invalid sizes", () => {
	expect(panelSize("tree", "12")).toBe(160);
	expect(panelSize("tree", "900")).toBe(900); // no small maximum: panels may grow to the edge
	expect(panelSize("chat", "2")).toBe(300);
	expect(panelSize("chat", "750")).toBe(750);
	expect(panelSize("tree", null)).toBe(220);
	expect(panelSize("chat", "broken")).toBe(380);
	expect(panelSize("tree", "245")).toBe(245);
});
it("moves each separator in the physical drag or arrow direction", () => {
	expect(panelSize("tree", 220, 16)).toBe(236);
	expect(panelSize("chat", 380, 16)).toBe(364);
	expect(panelSize("chat", 380, -41)).toBe(421);
	expect(panelSize("bottom", 200, -24)).toBe(224);
	expect(panelSize("bottom", 200, 24)).toBe(176);
});
it("restores the remembered session only when available in this folder", () => {
	expect(rememberedSession([{ id: "a" }, { id: "b" }], "b")).toBe("b");
	expect(rememberedSession([{ id: "a" }], "b")).toBeNull();
	expect(rememberedSession([{ id: "a" }], null)).toBeNull();
});
