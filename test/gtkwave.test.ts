import { mkdtemp, mkdir, writeFile, readFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { loadConfig } from "../src/config.ts";
import { createAppServer } from "../src/server/http.ts";
import { findGtkWave } from "../src/server/gtkwave.ts";
import type { Engine } from "../src/shared/engine.ts";

let dir: string;
beforeEach(async () => { dir = await mkdtemp(path.join(tmpdir(), "viewer-")); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

it("finds executable files in config, PATH and fallback order", async () => {
	const name = process.platform === "win32" ? "gtkwave.exe" : "gtkwave";
	const fromPath = path.join(dir, name);
	const fallback = path.join(dir, "fallback", name);
	await mkdir(path.dirname(fallback));
	await writeFile(fromPath, "", { mode: 0o755 });
	await writeFile(fallback, "", { mode: 0o755 });
	expect(await findGtkWave(process.execPath, dir, fallback)).toBe(process.execPath);
	expect(await findGtkWave("missing-executable", dir, fallback)).toBe(fromPath);
	expect(await findGtkWave(undefined, "", fallback)).toBe(fallback);
	expect(await findGtkWave(undefined, "", "")).toBeUndefined();
});

it("loads the shared viewer path and lets a machine override it", async () => {
	const local = path.join(dir, "overrides.json");
	await writeFile(path.join(dir, "config.json"), JSON.stringify({ gtkwave: "/shared/viewer" }));
	expect((await loadConfig(dir, local)).gtkwave).toBe("/shared/viewer");
	await writeFile(local, JSON.stringify({ gtkwave: "/local/viewer" }));
	expect((await loadConfig(dir, local)).gtkwave).toBe("/local/viewer");
});

async function withViewer(test: (url: string) => Promise<void>) {
	await writeFile(path.join(dir, "config.json"), JSON.stringify({ gtkwave: process.execPath }));
	const server = createAppServer({} as Engine, { root: dir });
	await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
	try { await test("http://127.0.0.1:" + (server.address() as AddressInfo).port + "/api/gtkwave"); }
	finally { await new Promise<void>(resolve => server.close(() => resolve())); }
}

function openWave(url: string, folder: string, file: string) {
	return fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ folder, path: file }) });
}

it("reports availability and opens a VCD as one argument in the configured viewer", async () => withViewer(async url => {
	expect(await (await fetch(url)).json()).toEqual({ available: true });
	const wave = path.join(dir, "trace & signal.vcd");
	const output = path.join(dir, "args.json");
	await writeFile(wave, 'require("node:fs").writeFileSync(' + JSON.stringify(output) + ', JSON.stringify(process.argv.slice(1)))');
	expect((await openWave(url, dir, path.basename(wave))).status).toBe(200);
	await vi.waitFor(async () => expect(JSON.parse(await readFile(output, "utf8"))).toEqual([wave]), { timeout: 5000 });
}));

it("rejects traversal, links outside the folder, missing files, directories and non-VCD files", async () => withViewer(async url => {
	const folder = path.join(dir, "project");
	await mkdir(folder);
	await mkdir(path.join(folder, "dir.vcd"));
	await writeFile(path.join(folder, "trace.txt"), "");
	await writeFile(path.join(dir, "other.vcd"), "");
	await symlink(dir, path.join(folder, "link"), "junction");
	for (const name of ["../other.vcd", "link/other.vcd", "missing.vcd", "dir.vcd", "trace.txt"]) {
		const response = await openWave(url, folder, name);
		expect(response.status, name).toBe(400);
		expect(await response.json()).toHaveProperty("error");
	}
}));
