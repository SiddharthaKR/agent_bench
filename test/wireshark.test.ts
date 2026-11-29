import { mkdtemp, mkdir, writeFile, readFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { loadConfig } from "../src/config.ts";
import { createAppServer } from "../src/server/http.ts";
import { findWireshark, resolveLocalPcap } from "../src/server/wireshark.ts";
import type { Engine } from "../src/shared/engine.ts";

let dir: string;
beforeEach(async () => { dir = await mkdtemp(path.join(tmpdir(), "wireshark-")); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

it("finds Wireshark in config, PATH and fallback order", async () => {
	const name = process.platform === "win32" ? "wireshark.exe" : "wireshark";
	const fromPath = path.join(dir, name);
	const fallback = path.join(dir, "fallback", name);
	await mkdir(path.dirname(fallback));
	await writeFile(fromPath, "", { mode: 0o755 });
	await writeFile(fallback, "", { mode: 0o755 });
	expect(await findWireshark(process.execPath, dir, fallback)).toBe(process.execPath);
	expect(await findWireshark("missing-executable", dir, fallback)).toBe(fromPath);
	expect(await findWireshark(undefined, "", fallback)).toBe(fallback);
	expect(await findWireshark(undefined, "", "")).toBeUndefined();
});

it("loads the shared wireshark path and lets a machine override it", async () => {
	const local = path.join(dir, "overrides.json");
	await writeFile(path.join(dir, "config.json"), JSON.stringify({ wireshark: "/shared/wireshark" }));
	expect((await loadConfig(dir, local)).wireshark).toBe("/shared/wireshark");
	await writeFile(local, JSON.stringify({ wireshark: "/local/wireshark" }));
	expect((await loadConfig(dir, local)).wireshark).toBe("/local/wireshark");
});

it("resolves a fetched pcap inside the open folder", async () => {
	const folder = path.join(dir, "proj");
	await mkdir(path.join(folder, ".agentbench", "fetched"), { recursive: true });
	const fetched = path.join(folder, ".agentbench", "fetched", "cap.pcap");
	await writeFile(fetched, "pcap");
	const direct = path.join(folder, "local.pcapng");
	await writeFile(direct, "pcapng");

	expect(await resolveLocalPcap(folder, "/tmp/cap.pcap")).toMatchObject({
		abs: fetched,
		rel: ".agentbench/fetched/cap.pcap",
	});
	expect(await resolveLocalPcap(folder, "local.pcapng")).toMatchObject({
		abs: direct,
		rel: "local.pcapng",
	});
	expect(await resolveLocalPcap(folder, "/tmp/missing.pcap")).toBeUndefined();
	expect(await resolveLocalPcap(folder, "../outside.pcap")).toBeUndefined();
});

async function withViewer(test: (url: string) => Promise<void>) {
	await writeFile(path.join(dir, "config.json"), JSON.stringify({ wireshark: process.execPath }));
	const server = createAppServer({} as Engine, { root: dir });
	await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
	try { await test("http://127.0.0.1:" + (server.address() as AddressInfo).port + "/api/wireshark"); }
	finally { await new Promise<void>(resolve => server.close(() => resolve())); }
}

function openPcap(url: string, folder: string, file: string) {
	return fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ folder, path: file }) });
}

it("reports availability and opens a fetched pcap as one argument in the configured viewer", async () => withViewer(async url => {
	const folder = path.join(dir, "project");
	await mkdir(path.join(folder, ".agentbench", "fetched"), { recursive: true });
	const pcap = path.join(folder, ".agentbench", "fetched", "trace & pkt.pcap");
	const output = path.join(dir, "args.json");
	await writeFile(pcap, 'require("node:fs").writeFileSync(' + JSON.stringify(output) + ', JSON.stringify(process.argv.slice(1)))');

	const checkAvail = await (await fetch(`${url}?folder=${encodeURIComponent(folder)}&path=${encodeURIComponent("/tmp/trace & pkt.pcap")}`)).json();
	expect(checkAvail).toEqual({ available: true, exists: true });

	const checkMissing = await (await fetch(`${url}?folder=${encodeURIComponent(folder)}&path=${encodeURIComponent("/tmp/missing.pcap")}`)).json();
	expect(checkMissing).toEqual({ available: true, exists: false });

	expect((await openPcap(url, folder, "/tmp/trace & pkt.pcap")).status).toBe(200);
	await vi.waitFor(async () => expect(JSON.parse(await readFile(output, "utf8"))).toEqual([pcap]), { timeout: 5000 });
}));

it("rejects traversal, links outside the folder, missing files, directories and non-pcap files", async () => withViewer(async url => {
	const folder = path.join(dir, "project");
	await mkdir(folder);
	await mkdir(path.join(folder, "dir.pcap"));
	await writeFile(path.join(folder, "trace.txt"), "");
	await writeFile(path.join(dir, "other.pcap"), "");
	await symlink(dir, path.join(folder, "link"), "junction");
	for (const name of ["../other.pcap", "link/other.pcap", "missing.pcap", "dir.pcap", "trace.txt"]) {
		const response = await openPcap(url, folder, name);
		expect(response.status, name).toBe(400);
		expect(await response.json()).toHaveProperty("error");
	}
}));
