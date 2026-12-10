import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { prepareFactoryCandidate } from "../src/factory/candidate.ts";
import { candidateRevision } from "../src/factory/supervisor.ts";
import type { Workflow } from "../src/shared/api.ts";
import { createWorkflowRun } from "../src/workflow.ts";

vi.mock("node:fs/promises", async importOriginal => {
	const fs = await importOriginal<typeof import("node:fs/promises")>();
	return { ...fs, rename: vi.fn(fs.rename) };
});

let root: string;
beforeEach(async () => { root = await mkdtemp(path.join(tmpdir(), "factory-promotion-")); });
afterEach(async () => {
	vi.mocked(rename).mockReset();
	await rm(root, { recursive: true, force: true });
});

async function prepare() {
	const workflow: Workflow = JSON.parse(await readFile("workflows/fpga-factory.json", "utf8"));
	const source = path.resolve("examples/factory/stream-counter");
	const candidate = (await prepareFactoryCandidate(source, root, "test", workflow))!;
	return { ...candidate, revision: await candidateRevision(candidate.workspace), published: path.join(root, "factory", "test", "promoted") };
}

const renameError = (code: string) => Object.assign(new Error(`${code}: rename failed`), { code });

it("publishes only the verified staged snapshot after a transient rename failure", async () => {
	const candidate = await prepare();
	vi.mocked(rename).mockRejectedValueOnce(renameError("EPERM"));
	const target = await candidate.promoteFactoryCandidate(candidate.revision);
	expect(await candidateRevision(target)).toBe(candidate.revision);
	expect(await readdir(candidate.published)).toEqual([candidate.revision]);
	expect(rename).toHaveBeenCalledTimes(2);
});

it("reports an exhausted rename as infrastructure and leaves no published snapshot", async () => {
	const source = path.join(root, "source");
	await mkdir(path.join(source, "checks"), { recursive: true });
	await writeFile(path.join(source, "project.json"), JSON.stringify({ commands: { gate: "node checks/gate.mjs" } }));
	await writeFile(path.join(source, "checks", "gate.mjs"), "console.log('PASS');\n");
	await writeFile(path.join(source, "goal.json"), JSON.stringify({ goalChecks: ["gate"], requirements: [{ id: "r", text: "Pass the gate" }] }));
	const workflow: Workflow = {
		id: "promotion", name: "Promotion", task: "", vars: {}, factory: { version: 1, goal: "goal.json", mode: "yolo" },
		steps: [{ id: "gate", type: "command", name: "Gate", projectCommand: "gate" }],
	};
	const candidate = (await prepareFactoryCandidate(source, root, "exhausted", workflow))!;
	const fs = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
	vi.mocked(rename).mockImplementation(async (from, to) => {
		if (path.basename(String(from)).startsWith(".stage-")) throw renameError("EPERM");
		await fs.rename(from, to);
	});
	const run = createWorkflowRun("exhausted", workflow, "", {
		...candidate,
		exec: async () => ({ code: 0, stdout: "PASS", stderr: "", timedOut: false, notFound: false }),
		runAgent: async () => { throw new Error("No worker required"); },
	});
	run.start();
	await vi.waitFor(() => expect(run.state.status).toBe("failed"), { timeout: 5000 });
	expect(run.state.factory?.checks, run.state.log.join("\n")).toEqual([expect.objectContaining({ stepId: "gate", passed: true })]);
	expect(run.state.factory?.promotionFailure, run.state.log.join("\n")).toBe("Factory promotion rename failed (EPERM).");
	expect(run.state.factory?.promotedWorkspace).toBeUndefined();
	expect(run.state.verifiedCandidate).toBeUndefined();
	expect(vi.mocked(rename).mock.calls.filter(([from]) => path.basename(String(from)).startsWith(".stage-")).length).toBe(7);
	expect(await readdir(path.join(root, "factory", "exhausted", "promoted"))).toEqual([]);
});

it("rejects changed content at the publication path", async () => {
	const candidate = await prepare();
	const target = await candidate.promoteFactoryCandidate(candidate.revision);
	await writeFile(path.join(target, "unexpected.sv"), "changed");
	await expect(candidate.promoteFactoryCandidate(candidate.revision)).rejects.toThrow("Previously published snapshot has changed");
	expect(rename).toHaveBeenCalledTimes(1);
});
