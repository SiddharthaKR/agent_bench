import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadWindowState, saveWindowState } from "../desktop/window-state.mjs";

let tempDir: string | undefined;
afterEach(async () => {
	if (tempDir) await rm(tempDir, { recursive: true, force: true });
	tempDir = undefined;
});

describe("window-state", () => {
	it("returns defaults when no state file exists and persists bounds", async () => {
		tempDir = await mkdtemp(path.join(os.tmpdir(), "win-state-"));
		const file = path.join(tempDir, "window-state.json");
		expect(loadWindowState(file)).toEqual({ width: 1280, height: 840 });

		saveWindowState(file, { x: 100, y: 120, width: 1400, height: 900, isMaximized: true });
		expect(loadWindowState(file)).toEqual({ x: 100, y: 120, width: 1400, height: 900, isMaximized: true });
	});
});
