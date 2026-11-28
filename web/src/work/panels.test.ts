import { describe, expect, it } from "vitest";
import * as panels from "./panels.ts";
import { panelSize } from "./preferences.ts";

describe("panel sizes", () => {
	it("clamps at the minimum and lets a panel grow to the edge of the window", () => {
		expect(panels.panelWidth("tree", -1)).toBe("160");
		expect(panels.panelWidth("chat", 20)).toBe("300");
		expect(panels.panelWidth("bottom", 50)).toBe("120");
		// No small fixed maximum any more: the layout's CSS stops a panel at the window edge.
		expect(panels.panelWidth("chat", 1500)).toBe("1500");
		expect(panels.panelWidth("bottom", 1100)).toBe("1100");
		expect(panels.panelWidth("tree", "236")).toBe("236");
	});
	it("resets missing and invalid sizes to their defaults", () => {
		expect(panels.panelWidth("tree", null)).toBe("220");
		expect(panels.panelWidth("chat", "invalid")).toBe("380");
		expect(panels.panelWidth("bottom", null)).toBe("280");
		expect(panels.panelWidth("repoMap", null)).toBe("220");
	});
	it("grows a panel when its handle is dragged away from it", () => {
		// The tree and commands sit before their handle; the others sit after it.
		expect(panelSize("tree", 220, 30)).toBe(250);
		expect(panelSize("commands", 160, 30)).toBe(190);
		expect(panelSize("repoMap", 220, -30)).toBe(250);
		expect(panelSize("chat", 380, -30)).toBe(410);
	});
});
