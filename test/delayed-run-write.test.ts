import { createThrottledSaver, writeJsonAtomic } from "../src/run-store.ts";
import { mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";

const root = mkdtempSync(path.join(tmpdir(), "project-test-"));
afterEach(() => { rmSync(root, { recursive: true, force: true }); vi.restoreAllMocks(); });

it("logs a delayed failure, then persists the pending change on retry", () => {
	vi.useFakeTimers();
	try {
		const log = vi.spyOn(console, "error").mockImplementation(() => {});
		const write = vi.fn().mockImplementationOnce(() => {}).mockImplementationOnce(() => { throw Error("disk full"); });
		const saver = createThrottledSaver({ intervalMs: 10, write });
		saver.schedule();
		saver.schedule();
		vi.advanceTimersByTime(10);
		expect(log).toHaveBeenCalled();
		saver.schedule();
		expect(write).toHaveBeenCalledTimes(3);
	} finally { vi.useRealTimers(); }
});
it("removes the unpublished file after a rename error", () => {
	mkdirSync(root, { recursive: true });
	expect(() => writeJsonAtomic(path.join(root, "run.json"), {}, { rename() { throw Error("busy"); } })).toThrow("busy");
	expect(readdirSync(root)).toEqual([]);
});
