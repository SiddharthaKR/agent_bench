import { readRawFile, readText, readTree, searchFiles } from "../src/server/files.ts";
import { mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";

const root = mkdtempSync(path.join(tmpdir(), "project-test-"));
afterEach(() => { rmSync(root, { recursive: true, force: true }); vi.restoreAllMocks(); });

it("hides exactly the configured settings file across project browsing", async () => {
	const hidden = path.join(root, "private.json");
	writeFileSync(hidden, "fixture");
	mkdirSync(path.join(root, "other"));
	writeFileSync(path.join(root, "other/private.json"), "fixture");
	expect((await readTree(root, hidden)).map(node => node.name)).toEqual(["other"]);
	expect((await searchFiles(root, "fixture", false, hidden)).map(match => match.file)).toEqual(["other/private.json"]);
	await expect(readText(root, "private.json", hidden)).rejects.toThrow();
	await expect(readRawFile(root, "private.json", hidden)).rejects.toThrow();
});
