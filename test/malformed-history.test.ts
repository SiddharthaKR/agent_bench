import { listSavedWorkflowRuns } from "../src/run-store.ts";
import { mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";

const root = mkdtempSync(path.join(tmpdir(), "project-test-"));
afterEach(() => { rmSync(root, { recursive: true, force: true }); vi.restoreAllMocks(); });

it("logs the damaged run and returns the other summary", () => {
	for (const id of ["good", "broken"]) {
		const dir = path.join(root, "workflow-runs", id);
		mkdirSync(dir, { recursive: true });
		writeFileSync(path.join(dir, "run.json"), JSON.stringify({ id, task: id === "good" ? "build" : null,
			workflow: { id: "flow", name: "Flow" }, state: { status: "done" }, folder: root, startedAt: "2026-01-01" }));
	}
	const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
	expect(listSavedWorkflowRuns(root).map(run => run.id)).toEqual(["good"]);
	expect(warn).toHaveBeenCalledWith(expect.stringContaining("broken"));
});
