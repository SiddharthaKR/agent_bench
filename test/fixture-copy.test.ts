import { cp, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { outsideRuns } from "./fixture-copy.ts";

// Codex CR-06: the fixture copies dropped every file when the checkout itself sat under a folder named runs
// (Harness/runs/rfsoc-tasks/h0/rev-…), because the filter tested the absolute path.
let root: string;
beforeEach(async () => { root = await mkdtemp(path.join(tmpdir(), "fixture-copy-")); });
afterEach(() => rm(root, { recursive: true, force: true }));

it("copies a fixture under a parent named runs, and still leaves out the fixture's own runs folder", async () => {
	const fixture = path.join(root, "runs", "h0", "fx");
	await mkdir(path.join(fixture, "rtl"), { recursive: true });
	await mkdir(path.join(fixture, "runs", "r1"), { recursive: true });
	await writeFile(path.join(fixture, "rtl", "a.sv"), "module a; endmodule\n");
	await writeFile(path.join(fixture, "runs", "r1", "trace.jsonl"), "{}\n");
	await writeFile(path.join(fixture, "runs.md"), "notes\n");
	const target = path.join(root, "copy");
	await cp(fixture, target, { recursive: true, filter: outsideRuns(fixture) });
	expect((await readdir(target)).sort()).toEqual(["rtl", "runs.md"]);
	expect(await readdir(path.join(target, "rtl"))).toEqual(["a.sv"]);
});
