// REL3-G3: a Factory task starts only after the editor's own saves have landed, so the candidate reads what the user sees.
import { expect, it, vi } from "vitest";
import { saveBeforeFactory } from "./factory-send.ts";
import type { TabDoc } from "./tabs.ts";

const tab = (path: string, text: string, saved: string, conflict = false): TabDoc => ({ path, text, saved, conflict, folder: "/p" } as TabDoc);

function editor(initial: TabDoc[]) {
	let tabs = initial;
	const pending: Array<{ resolve: () => void; reject: (error: Error) => void }> = [];
	const flush = vi.fn(() => new Promise<void>((resolve, reject) => pending.push({ resolve, reject })));
	return {
		file: { tabs: () => tabs, flush },
		set: (next: TabDoc[]) => { tabs = next; },
		settle: async (next: TabDoc[], error?: Error) => { await vi.waitFor(() => expect(pending.length).toBeGreaterThan(0)); tabs = next; const p = pending.shift()!; if (error) p.reject(error); else p.resolve(); },
		flush,
	};
}

it("waits for a delayed save of every dirty tab, active or not, before it lets the task start", async () => {
	const e = editor([tab("a.sv", "new", "old"), tab("b.sv", "edited", "")]);
	let done = false;
	const result = saveBeforeFactory(e.file, "en").then((value) => { done = true; return value; });
	await Promise.resolve();
	expect(done).toBe(false);
	await e.settle([tab("a.sv", "new", "new"), tab("b.sv", "edited", "edited")]);
	expect(await result).toBeNull();
	expect(e.flush).toHaveBeenCalledTimes(1);
});

it("saves again when edits were typed during the save, and stops if they keep coming", async () => {
	const e = editor([tab("a.sv", "1", "0")]);
	const ok = saveBeforeFactory(e.file, "en");
	await e.settle([tab("a.sv", "2", "1")]);
	await e.settle([tab("a.sv", "2", "2")]);
	expect(await ok).toBeNull();
	const busy = editor([tab("a.sv", "1", "0")]);
	const stopped = saveBeforeFactory(busy.file, "en");
	await busy.settle([tab("a.sv", "2", "1")]);
	await busy.settle([tab("a.sv", "3", "2")]);
	expect(await stopped).toBe("a.sv still has unsaved edits, so the factory task did not start. Save it, then send again.");
});

it.each([
	["en", "Saving failed, so the factory task did not start: disk full"],
	["ja", "保存に失敗したため、ファクトリータスクは開始されませんでした: disk full"],
] as const)("keeps everything and starts nothing when a save fails (%s)", async (language, message) => {
	const e = editor([tab("a.sv", "new", "old")]);
	const result = saveBeforeFactory(e.file, language);
	await e.settle([tab("a.sv", "new", "old")], new Error("disk full"));
	expect(await result).toBe(message);
});

it.each([
	["en", "a.sv changed on disk while it had unsaved edits. Resolve that first; the factory task did not start."],
	["ja", "a.sv は未保存の編集がある間にディスク上で変更されました。先に解決してください。ファクトリータスクは開始されませんでした。"],
] as const)("never saves over a conflict (%s)", async (language, message) => {
	const e = editor([tab("a.sv", "mine", "old", true)]);
	expect(await saveBeforeFactory(e.file, language)).toBe(message);
	expect(e.flush).not.toHaveBeenCalled();
});

it("does nothing when every tab is saved", async () => {
	const e = editor([tab("a.sv", "same", "same")]);
	expect(await saveBeforeFactory(e.file, "en")).toBeNull();
	expect(e.flush).not.toHaveBeenCalled();
});
