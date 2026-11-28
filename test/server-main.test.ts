import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer } from "../src/server/main.ts";

let tempDir: string | undefined;
afterEach(async () => {
	if (tempDir) await rm(tempDir, { recursive: true, force: true });
	tempDir = undefined;
});

describe("startServer", () => {
	it("starts on port 0, serves /api/config, and stops on close()", async () => {
		tempDir = await mkdtemp(path.join(os.tmpdir(), "server-main-"));
		const root = path.join(tempDir, "root");
		const dataDir = path.join(tempDir, "data");
		await mkdir(path.join(root, "agents", "coder"), { recursive: true });
		await mkdir(path.join(root, "web", "dist"), { recursive: true });
		await writeFile(path.join(root, "config.json"), JSON.stringify({ servers: {}, commands: {} }));
		await writeFile(path.join(root, "agents", "coder", "agent.json"), JSON.stringify({ name: "Coder", tools: ["read_file"] }));
		await writeFile(path.join(root, "web", "dist", "index.html"), "<!doctype html><html><body>ok</body></html>");

		const handle = await startServer({ root, dataDir, port: 0, host: "127.0.0.1", folder: tempDir });
		try {
			expect(handle.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
			const res = await fetch(`${handle.url}/api/config`);
			expect(res.status).toBe(200);
			const cfg = await res.json() as { agents: { id: string }[]; defaultFolder: string };
			expect(cfg.agents.map((a) => a.id)).toEqual(["coder"]);
			expect(cfg.defaultFolder).toBe(tempDir);
		} finally {
			await handle.close();
		}
		await expect(fetch(`${handle.url}/api/config`)).rejects.toThrow();
	});
});
