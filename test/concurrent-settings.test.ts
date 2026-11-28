import { readAgentMcpEnv, saveMcpEnv } from "../src/config.ts";
import { mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";

const root = mkdtempSync(path.join(tmpdir(), "project-test-"));
afterEach(() => { rmSync(root, { recursive: true, force: true }); vi.restoreAllMocks(); });

it("retains both concurrent edits to one settings file", async () => {
	const settings = path.join(root, "settings.json");
	await Promise.all(["A", "B"].map(agent => saveMcpEnv(settings, agent, "local", { value: agent })));
	for (const agent of ["A", "B"]) {
		expect(await readAgentMcpEnv(settings, agent)).toEqual({ local: { value: agent } });
	}
});
