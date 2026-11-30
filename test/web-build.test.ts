import { mkdtemp, mkdir, rm, writeFile, utimes } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { webBuildIsStale } from "../desktop/web-build.mjs";

async function project() {
	const root = await mkdtemp(path.join(os.tmpdir(), "web-build-"));
	await mkdir(path.join(root, "web", "src", "deep"), { recursive: true });
	await mkdir(path.join(root, "web", "dist"), { recursive: true });
	return root;
}
const touch = async (file: string, seconds: number) => {
	await writeFile(file, "x");
	const when = new Date(Date.UTC(2026, 10, 30, 0, 0, seconds));
	await utimes(file, when, when);
};

describe("webBuildIsStale", () => {
	it("is stale when the built page is missing", async () => {
		const root = await project();
		try {
			await touch(path.join(root, "web", "src", "a.tsx"), 1);
			expect(webBuildIsStale(root)).toBe(true);
		} finally { await rm(root, { recursive: true, force: true }); }
	});
	it("is fresh when the build is newer than every source file", async () => {
		const root = await project();
		try {
			await touch(path.join(root, "web", "src", "deep", "a.tsx"), 1);
			await touch(path.join(root, "web", "index.html"), 1);
			await touch(path.join(root, "web", "dist", "index.html"), 5);
			expect(webBuildIsStale(root)).toBe(false);
		} finally { await rm(root, { recursive: true, force: true }); }
	});
	it("is stale when a nested source file is newer than the build", async () => {
		const root = await project();
		try {
			await touch(path.join(root, "web", "dist", "index.html"), 5);
			await touch(path.join(root, "web", "src", "deep", "a.tsx"), 9);
			expect(webBuildIsStale(root)).toBe(true);
		} finally { await rm(root, { recursive: true, force: true }); }
	});
});
