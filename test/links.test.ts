import { describe, expect, it } from "vitest";
import { isAppPage, isSafeExternal } from "../desktop/links.mjs";

describe("desktop links", () => {
	const origin = "http://127.0.0.1:5123";

	it("treats only the app's own origin as an app page", () => {
		expect(isAppPage("http://127.0.0.1:5123/", origin)).toBe(true);
		expect(isAppPage("http://127.0.0.1:5123/api/config", origin)).toBe(true);
		// Same prefix, different port: another program, not the app.
		expect(isAppPage("http://127.0.0.1:51234/", origin)).toBe(false);
		expect(isAppPage("http://127.0.0.1:5123.evil.com/", origin)).toBe(false);
		expect(isAppPage("not a url", origin)).toBe(false);
	});

	it("opens only web links in the system browser", () => {
		expect(isSafeExternal("https://github.com/x")).toBe(true);
		expect(isSafeExternal("http://example.com")).toBe(true);
		// A link in an agent reply must never start a local program or open a file.
		expect(isSafeExternal("file:///C:/Windows/System32/calc.exe")).toBe(false);
		expect(isSafeExternal("ms-settings:display")).toBe(false);
		expect(isSafeExternal("javascript:alert(1)")).toBe(false);
		expect(isSafeExternal("not a url")).toBe(false);
	});
});
