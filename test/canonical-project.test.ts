import { realpathSync, symlinkSync } from "node:fs";
import { resolveInWorkspace } from "../src/tools/paths.ts";
import { mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";

const root = mkdtempSync(path.join(tmpdir(), "project-test-"));
afterEach(() => { rmSync(root, { recursive: true, force: true }); vi.restoreAllMocks(); });

it("resolves new descendants of a linked project against its real folder", () => {
	const project = path.join(root, "project");
	mkdirSync(project);
	const alias = path.join(root, "alias");
	symlinkSync(project, alias, "junction");
	expect(resolveInWorkspace(alias, "new/file")).toEqual({
		ok: true, abs: path.join(realpathSync(project), "new/file"), rel: "new/file",
	});
});
