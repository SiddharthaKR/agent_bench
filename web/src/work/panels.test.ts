import { describe, expect, it } from "vitest";
import * as panels from "./panels.ts";

describe("panel widths", () => {
	it("clamps and serializes tree and chat widths", () => {
		expect(panels.panelWidth("tree", -1)).toBe("160");
		expect(panels.panelWidth("tree", 900)).toBe("480");
		expect(panels.panelWidth("chat", 20)).toBe("300");
		expect(panels.panelWidth("chat", 900)).toBe("720");
		expect(panels.panelWidth("tree", "236")).toBe("236");
	});
	it("resets missing and invalid sizes to their defaults", () => {
		expect(panels.panelWidth("tree", null)).toBe("220");
		expect(panels.panelWidth("chat", "invalid")).toBe("380");
	});
});
