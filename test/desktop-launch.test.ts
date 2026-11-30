import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

describe("desktop/launch.mjs", () => {
	it("launches electron from a directory containing spaces and exits non-zero on spawn error", async () => {
		const base = await mkdtemp(path.join(os.tmpdir(), "launch-space-"));
		const root = path.join(base, "Agent Bench");
		try {
			await mkdir(path.join(root, "desktop"), { recursive: true });
			await mkdir(path.join(root, "web", "dist"), { recursive: true });
			await mkdir(path.join(root, "node_modules", "electron"), { recursive: true });
			await writeFile(path.join(root, "desktop", "launch.mjs"), await readFile("desktop/launch.mjs", "utf8"));
			await writeFile(path.join(root, "desktop", "web-build.mjs"), await readFile("desktop/web-build.mjs", "utf8"));
			await writeFile(path.join(root, "web", "dist", "index.html"), "<html></html>");
			await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "stub-app", main: "stub-main.cjs" }));
			await writeFile(
				path.join(root, "stub-main.cjs"),
				"const fs = require('node:fs'); fs.writeFileSync('launched.txt', 'ok'); process.exit(0);\n",
			);
			await writeFile(
				path.join(root, "node_modules", "electron", "package.json"),
				JSON.stringify({ name: "electron", main: "index.js" }),
			);
			await writeFile(
				path.join(root, "node_modules", "electron", "index.js"),
				`module.exports = ${JSON.stringify(process.execPath)};\n`,
			);

			const okRun = spawnSync(process.execPath, [path.join(root, "desktop", "launch.mjs")], {
				cwd: root,
				encoding: "utf8",
			});
			expect(okRun.status, okRun.stderr).toBe(0);
			expect(await readFile(path.join(root, "launched.txt"), "utf8")).toBe("ok");

			await writeFile(
				path.join(root, "node_modules", "electron", "index.js"),
				`module.exports = ${JSON.stringify(path.join(root, "missing-electron.exe"))};\n`,
			);
			const errRun = spawnSync(process.execPath, [path.join(root, "desktop", "launch.mjs")], {
				cwd: root,
				encoding: "utf8",
			});
			expect(errRun.status).not.toBe(0);
		} finally {
			await rm(base, { recursive: true, force: true });
		}
	});
});
