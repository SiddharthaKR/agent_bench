import { describe, expect, it } from "vitest";
import { loadPreferences, savePreferences, replaceOwnedStorage } from "../desktop/preferences.mjs";
import fs from "node:fs/promises";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import os from "node:os";
import path from "node:path";

async function withTempFile(run) {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), "agent-bench-preferences-"));
	try { await run(path.join(dir, "preferences.json")); }
	finally { await fs.rm(dir, { recursive: true, force: true }); }
}

describe("desktop preferences", () => {
	it("restores only once per renderer session and snapshots current app keys on unload", () => {
		const values = new Map([["other.key", "leave-alone"]]);
		const localStorage = {
			get length() { return values.size; },
			key(index) { return [...values.keys()][index] ?? null; },
			getItem(key) { return values.get(key) ?? null; },
			setItem(key, value) { values.set(key, String(value)); },
			removeItem(key) { values.delete(key); },
		};
		const session = new Map();
		const sessionStorage = { getItem: (key) => session.get(key) ?? null, setItem: (key, value) => session.set(key, value) };
		const unload = new Map();
		const sent = [];
		let restores = 0;
		const ipcRenderer = { sendSync(channel, payload) {
			sent.push([channel, payload]);
			if (channel.endsWith("restore-preferences")) {
				restores += 1;
				return JSON.stringify({ keys: ["ab.folder", "ab.tour"], values: { "ab.folder": "C:/restored", "ab.tour": "done" } });
			}
			return true;
		} };
		const runPreload = () => vm.runInNewContext(readFileSync(new URL("../desktop/preload.cjs", import.meta.url), "utf8"), {
			require: (name) => name === "electron" ? { ipcRenderer, contextBridge: { exposeInMainWorld() {} } } : (() => { throw new Error("Unexpected preload dependency"); })(),
			location: { origin: "http://127.0.0.1:1234" }, localStorage, sessionStorage,
			window: { addEventListener: (name, callback) => unload.set(name, callback) },
		});

		runPreload();
		expect(values.get("ab.folder")).toBe("C:/restored");
		expect(values.get("ab.tour")).toBe("done");
		expect(values.get("other.key")).toBe("leave-alone");
		values.set("ab.folder", "C:/newer-session-edit");
		values.delete("ab.tour");
		runPreload();
		expect(restores).toBe(1);
		expect(values.get("ab.folder")).toBe("C:/newer-session-edit");
		expect(values.has("ab.tour")).toBe(false);
		values.set("ab.unowned", "filtered-by-main");
		unload.get("beforeunload")();
		const [channel, raw] = sent.at(-1);
		expect(channel).toBe("agent-bench:save-preferences");
		expect(JSON.parse(raw)).toEqual({ "ab.folder": "C:/newer-session-edit", "ab.unowned": "filtered-by-main" });
	});

	it("round trips actual folder, settings, and tour keys and replaces prior snapshot", async () => {
		await withTempFile(async (file) => {
			savePreferences(file, { "ab.folder": "C:/projects/demo", "ab.settings": "{\"theme\":\"dark\"}", "ab.tour": "done", "ab.session.C:/projects/demo": "s1", "ab.panel.tree": "260" });
			expect(loadPreferences(file)).toEqual({ "ab.folder": "C:/projects/demo", "ab.settings": "{\"theme\":\"dark\"}", "ab.tour": "done", "ab.session.C:/projects/demo": "s1", "ab.panel.tree": "260" });
			savePreferences(file, { "ab.folder": "C:/projects/next" });
			expect(loadPreferences(file)).toEqual({ "ab.folder": "C:/projects/next" });
		});
	});

	it("ignores unowned keys and non-string values", async () => {
		await withTempFile(async (file) => {
			savePreferences(file, { "ab.folder": "C:/projects/demo", "ab.unowned": "secret", "other.key": "x", "ab.lab": true });
			expect(loadPreferences(file)).toEqual({ "ab.folder": "C:/projects/demo" });
		});
	});

	it("treats malformed persistence as empty", async () => {
		await withTempFile(async (file) => {
			await fs.writeFile(file, "{broken", "utf8");
			expect(loadPreferences(file)).toEqual({});
		});
	});

	it("removes stale owned browser keys before applying the saved snapshot", () => {
		const values = new Map([["ab.folder", "stale"], ["ab.tour", "done"], ["ab.unowned", "keep"], ["other.key", "keep"]]);
		const storage = {
			get length() { return values.size; },
			key(index) { return [...values.keys()][index] ?? null; },
			getItem(key) { return values.get(key) ?? null; },
			setItem(key, value) { values.set(key, value); },
			removeItem(key) { values.delete(key); },
		};
		replaceOwnedStorage(storage, ["ab.folder", "ab.tour"], { "ab.folder": "fresh" });
		expect(values.get("ab.folder")).toBe("fresh");
		expect(values.has("ab.tour")).toBe(false);
		expect(values.get("ab.unowned")).toBe("keep");
		expect(values.get("other.key")).toBe("keep");
	});
});
