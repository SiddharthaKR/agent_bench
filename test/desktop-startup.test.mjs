import { describe, expect, it, vi } from "vitest";
import { claimInstance, loadAppPage } from "../desktop/startup.mjs";

describe("desktop startup", () => {
	it("quits a second instance without registering another window", () => {
		const app = { requestSingleInstanceLock: () => false, quit: vi.fn(), on: vi.fn() };
		expect(claimInstance(app, () => null)).toBe(false);
		expect(app.quit).toHaveBeenCalledOnce();
		expect(app.on).not.toHaveBeenCalled();
	});

	it("brings the primary window back on a repeated launch", () => {
		let onSecond;
		const window = { isDestroyed: () => false, isMinimized: () => true, restore: vi.fn(), show: vi.fn(), focus: vi.fn() };
		const app = { requestSingleInstanceLock: () => true, quit: vi.fn(), on: (_name, callback) => { onSecond = callback; } };
		expect(claimInstance(app, () => window)).toBe(true);
		onSecond();
		expect(window.restore).toHaveBeenCalledOnce();
		expect(window.show).toHaveBeenCalledOnce();
		expect(window.focus).toHaveBeenCalledOnce();
	});

	it("retries a transient network-service load failure on the same local URL", async () => {
		const window = { isDestroyed: () => false, loadURL: vi.fn().mockRejectedValueOnce(Object.assign(new Error("ERR_FAILED"), { errno: -2 })).mockResolvedValue(undefined) };
		const wait = vi.fn().mockResolvedValue(undefined);
		expect(await loadAppPage(window, "http://127.0.0.1:1234", { wait, log: vi.fn() })).toBe(true);
		expect(window.loadURL.mock.calls).toEqual([["http://127.0.0.1:1234"], ["http://127.0.0.1:1234"]]);
		expect(wait).toHaveBeenCalledOnce();
	});

	it("bounds retries and preserves the final startup error", async () => {
		const error = Object.assign(new Error("ERR_FAILED"), { errno: -2 });
		const window = { isDestroyed: () => false, loadURL: vi.fn().mockRejectedValue(error) };
		const wait = vi.fn().mockResolvedValue(undefined);
		await expect(loadAppPage(window, "http://127.0.0.1:1234", { wait, log: vi.fn() })).rejects.toBe(error);
		expect(window.loadURL).toHaveBeenCalledTimes(3);
		expect(wait).toHaveBeenCalledTimes(2);
	});

	it("does not retry certificate failures", async () => {
		const error = Object.assign(new Error("ERR_CERT_AUTHORITY_INVALID"), { errno: -202 });
		const window = { isDestroyed: () => false, loadURL: vi.fn().mockRejectedValue(error) };
		const wait = vi.fn();
		await expect(loadAppPage(window, "http://127.0.0.1:1234", { wait, log: vi.fn() })).rejects.toBe(error);
		expect(window.loadURL).toHaveBeenCalledOnce();
		expect(wait).not.toHaveBeenCalled();
	});

	it("stops retrying if the user closes the window", async () => {
		let destroyed = false;
		const window = { isDestroyed: () => destroyed, loadURL: vi.fn().mockRejectedValue(Object.assign(new Error("ERR_FAILED"), { errno: -2 })) };
		expect(await loadAppPage(window, "http://127.0.0.1:1234", { wait: async () => { destroyed = true; }, log: vi.fn() })).toBe(false);
		expect(window.loadURL).toHaveBeenCalledOnce();
	});
});

describe("desktop content security policy", () => {
	it("limits the app origin to itself and leaves other origins alone", async () => {
		const { APP_CSP, installCsp } = await import("../desktop/csp.mjs");
		let handler;
		installCsp({ webRequest: { onHeadersReceived: (fn) => { handler = fn; } } }, "http://127.0.0.1:5");
		const run = (url) => { let out; handler({ url, responseHeaders: { A: ["b"] } }, (r) => { out = r.responseHeaders; }); return out; };
		expect(run("http://127.0.0.1:5/")["Content-Security-Policy"]).toEqual([APP_CSP]);
		expect(run("http://127.0.0.1:6/")["Content-Security-Policy"]).toBeUndefined();
		expect(APP_CSP).toMatch(/default-src 'self'/);
		expect(APP_CSP).toMatch(/font-src 'self'/);
		expect(APP_CSP).not.toMatch(/https?:\/\/(?!127)/);
	});
});
