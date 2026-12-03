import { expect, it } from "vitest";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { readEvalCatalog } from "../src/dashboard-catalog.ts";
import { validateTask } from "../src/project-tasks.ts";

const evalRoot = path.resolve("examples/eval");

it("every HLS task manifest is a valid held-out hls check with its private spec", async () => {
	const ids = (await readdir(path.join(evalRoot, "tasks/hls"), { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name);
	expect(ids.length).toBeGreaterThanOrEqual(3);
	for (const id of ids) {
		const task = validateTask(JSON.parse(await readFile(path.join(evalRoot, "tasks/hls", id, "task.json"), "utf8")));
		expect(task).toMatchObject({ project: "hls", split: "heldout", check: { kind: "hls" } });
		expect(JSON.parse(await readFile(path.join(evalRoot, "tasks/hls", id, "check", task.check.file), "utf8"))).toHaveProperty("top");
	}
});

it("lists HLS tasks only when Vitis HLS is available, and uses neutral wording", async () => {
	const options = { evalRoot, probe: async () => true, verilogProblems: () => ({ dev: [], heldout: [] }), bash: undefined };
	const ready = await readEvalCatalog(path.resolve("."), new URLSearchParams(), { ...options, hasVitis: true });
	const project = ready.suites.find((s) => s.id === "project")!;
	expect(project.tasks.map((t) => t.id)).toEqual(expect.arrayContaining(["hls/dot-accumulator", "hls/float-accumulate", "hls/window-ports"]));
	expect(project.description).toContain("private target RFSoC");
	expect(project.description).not.toMatch(/zcu/i);
	const missing = await readEvalCatalog(path.resolve("."), new URLSearchParams(), { ...options, hasVitis: false });
	expect(missing.suites.find((s) => s.id === "project")!.tasks.some((t) => t.id.startsWith("hls/"))).toBe(false);
});

it("rejects a manifest that mixes the hls kind with a missing check file", () => {
	expect(() => validateTask({ project: "hls", files: ["hls/a.cpp"], seconds: 60, check: { kind: "hls" } })).toThrow();
});
