import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createEntry, deleteEntry, renameEntry } from "../src/server/files.ts";

let folder: string;
beforeEach(async () => { folder = await mkdtemp(path.join(tmpdir(), "file-actions-")); });
afterEach(async () => { await rm(folder, { recursive: true, force: true }); });

describe("file tree actions", () => {
	it("creates an empty file, its parent folders, and a folder", async () => {
		expect(await createEntry(folder, "web/index.html", false)).toEqual({ path: "web/index.html" });
		expect(await readFile(path.join(folder, "web", "index.html"), "utf8")).toBe("");
		await createEntry(folder, "rtl", true);
		expect((await readdir(folder)).sort()).toEqual(["rtl", "web"]);
	});

	it("never replaces an existing file", async () => {
		await writeFile(path.join(folder, "a.sv"), "module a; endmodule\n");
		await expect(createEntry(folder, "a.sv", false)).rejects.toMatchObject({ status: 409 });
		expect(await readFile(path.join(folder, "a.sv"), "utf8")).toBe("module a; endmodule\n");
	});

	it("renames files and folders without overwriting", async () => {
		await writeFile(path.join(folder, "a.sv"), "A");
		await writeFile(path.join(folder, "b.sv"), "B");
		await expect(renameEntry(folder, "a.sv", "b.sv")).rejects.toMatchObject({ status: 409 });
		expect(await renameEntry(folder, "a.sv", "rtl/top.sv")).toEqual({ path: "rtl/top.sv" });
		expect(await readFile(path.join(folder, "rtl", "top.sv"), "utf8")).toBe("A");
		await expect(renameEntry(folder, "rtl", "rtl/inner")).rejects.toMatchObject({ status: 400 });
	});

	it("allows a case-only rename", async () => {
		await writeFile(path.join(folder, "readme.md"), "x");
		await renameEntry(folder, "readme.md", "README.md");
		expect(await readdir(folder)).toEqual(["README.md"]);
	});

	it("deletes a file or a whole folder", async () => {
		await mkdir(path.join(folder, "sim", "out"), { recursive: true });
		await writeFile(path.join(folder, "sim", "out", "w.vcd"), "x");
		await writeFile(path.join(folder, "keep.txt"), "x");
		await deleteEntry(folder, "sim");
		expect(await readdir(folder)).toEqual(["keep.txt"]);
		await expect(deleteEntry(folder, "sim")).rejects.toMatchObject({ status: 404 });
	});

	it("refuses the project folder itself, paths outside it, and the hidden settings file", async () => {
		await expect(deleteEntry(folder, ".")).rejects.toMatchObject({ status: 400 });
		await expect(deleteEntry(folder, "../x")).rejects.toMatchObject({ status: 400 });
		await expect(createEntry(folder, "", false)).rejects.toMatchObject({ status: 400 });
		const hidden = path.join(folder, "config.local.json");
		await writeFile(hidden, "{}");
		await expect(deleteEntry(folder, "config.local.json", hidden)).rejects.toMatchObject({ status: 403 });
		await expect(renameEntry(folder, "config.local.json", "x.json", hidden)).rejects.toMatchObject({ status: 403 });
	});
});
