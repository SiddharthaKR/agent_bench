import { mkdtemp, mkdir, readdir, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { watchTree, type TreeWatcher } from "../src/server/tree-watch.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(check: () => boolean, ms = 4000): Promise<boolean> {
	const end = Date.now() + ms;
	while (Date.now() < end) { if (check()) return true; await sleep(50); }
	return check();
}

let folder: string;
let watcher: TreeWatcher | undefined;
beforeEach(async () => {
	folder = await mkdtemp(path.join(tmpdir(), "tree-watch-"));
	await mkdir(path.join(folder, "rtl"));
	await mkdir(path.join(folder, "node_modules"));
});
afterEach(async () => { watcher?.close(); await rm(folder, { recursive: true, force: true }); });

it("leaves watched folders free to rename and delete (Windows locks a folder that has its own watch)", async () => {
	await mkdir(path.join(folder, "ip", "fifo"), { recursive: true });
	await writeFile(path.join(folder, "ip", "fifo", "fifo.v"), "x");
	watcher = watchTree(folder, () => {}, 50);
	await sleep(300);
	await rename(path.join(folder, "ip"), path.join(folder, "vendor_ip"));
	await rm(path.join(folder, "vendor_ip"), { recursive: true });
	expect((await readdir(folder)).sort()).toEqual(["node_modules", "rtl"]);
});

describe.each(["recursive", "per-folder"] as const)("watchTree (%s)", (mode) => {
	it("reports files pasted into the project and into new subfolders", async () => {
		let count = 0;
		watcher = watchTree(folder, () => { count++; }, 50, mode);
		await sleep(300);
		await writeFile(path.join(folder, "rtl", "pasted.sv"), "module p; endmodule\n");
		expect(await until(() => count > 0)).toBe(true);

		// A folder pasted in after watching started is watched too.
		await mkdir(path.join(folder, "ip"));
		expect(await until(() => count > 1)).toBe(true);
		await sleep(300);
		const before = count;
		await writeFile(path.join(folder, "ip", "core.v"), "module c; endmodule\n");
		expect(await until(() => count > before)).toBe(true);
	});

	it("ignores folders the Files panel hides", async () => {
		let count = 0;
		watcher = watchTree(folder, () => { count++; }, 50, mode);
		await sleep(300);
		await writeFile(path.join(folder, "node_modules", "x.js"), "1");
		await sleep(600);
		expect(count).toBe(0);
	});

	it("stops reporting after close", async () => {
		let count = 0;
		watcher = watchTree(folder, () => { count++; }, 50, mode);
		await sleep(300);
		watcher.close();
		await writeFile(path.join(folder, "late.txt"), "x");
		await sleep(400);
		expect(count).toBe(0);
	});
});
