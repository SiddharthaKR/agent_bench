import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { startServer } from "../../../src/server/main.ts";

// Keep the HTTP route real while avoiding a dataset or model dependency.
vi.mock("../src/eval-run.ts", () => ({
	createEvalRun: (id: string) => ({ id, start: () => {}, stop: () => {}, subscribe: () => () => {} }),
}));

it("starts an eval with a server defined only in the data directory", async () => {
	const dataDir = await mkdtemp(path.join(os.tmpdir(), "eval-start-"));
	try {
		await writeFile(path.join(dataDir, "config.local.json"), JSON.stringify({
			servers: { fixture: { model: "fixture", baseUrl: "http://localhost" } },
		}));
		const handle = await startServer({ root: process.cwd(), dataDir, port: 0, host: "127.0.0.1", folder: dataDir });
		try {
			const response = await fetch(`${handle.url}/api/verilog-eval/runs`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ server: "fixture", workflowId: "verilog-raw", problems: ["sample"] }),
			});
			const result = await response.json() as { id?: string };
			expect(response.status, JSON.stringify(result)).toBe(200);
			expect(result.id).toEqual(expect.any(String));
		} finally {
			await handle.close();
		}
	} finally {
		await rm(dataDir, { recursive: true, force: true });
	}
});
