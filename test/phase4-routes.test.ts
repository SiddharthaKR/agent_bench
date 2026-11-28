import { mkdtemp, rm, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createAppServer } from "../src/server/http.ts";
import type { Engine } from "../src/shared/engine.ts";

const tempDirs: string[] = [];
const servers: ReturnType<typeof createAppServer>[] = [];

async function makeTempDir(prefix: string): Promise<string> {
	const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

function fakeEngine(): Engine {
	return {
		config: async () => ({ agents: [], servers: [], defaultFolder: process.cwd() }),
		createSession: async () => { throw new Error("unused"); },
		listWorkflows: async () => [],
		saveWorkflow: async () => {},
		deleteWorkflow: async () => {},
		createWorkflowRun: async () => { throw new Error("unused"); },
	};
}

async function startServer(): Promise<string> {
	const server = createAppServer(fakeEngine());
	servers.push(server);
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const addr = server.address() as AddressInfo;
	return `http://127.0.0.1:${addr.port}`;
}

afterEach(async () => {
	while (servers.length > 0) {
		await new Promise<void>((resolve) => servers.pop()!.close(() => resolve()));
	}
	while (tempDirs.length > 0) {
		await rm(tempDirs.pop()!, { recursive: true, force: true });
	}
});

describe("Phase 4 HTTP routes", () => {
	it("creates example project.json, adds commands, and reports validation errors", async () => {
		const dir = await makeTempDir("p4-routes-");
		const base = await startServer();

		const initial = await fetch(`${base}/api/project-commands?folder=${encodeURIComponent(dir)}`).then((r) => r.json()) as { exists: boolean; commands: unknown[] };
		expect(initial.exists).toBe(false);
		expect(initial.commands).toEqual([]);

		const created = await fetch(`${base}/api/project-commands`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ folder: dir, action: "template" }),
		}).then((r) => r.json()) as { exists: boolean; commands: { name: string }[] };
		expect(created.exists).toBe(true);
		expect(created.commands.map((c) => c.name)).toEqual(["sim", "synth", "timing", "hls", "plot", "doca"]);

		const added = await fetch(`${base}/api/project-commands`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ folder: dir, action: "add", name: "lint", run: "verilator --lint-only top.sv", label: "Lint", seconds: 120, agentTool: true }),
		}).then((r) => r.json()) as { commands: { name: string }[]; agentTools: string[] };
		expect(added.commands.map((c) => c.name)).toContain("lint");
		expect(added.agentTools).toContain("lint");

		const badRes = await fetch(`${base}/api/project-commands`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ folder: dir, action: "add", name: "BAD", run: "echo x" }),
		});
		expect(badRes.status).toBe(400);

		// The example must never overwrite a project.json that is already there.
		const again = await fetch(`${base}/api/project-commands`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ folder: dir, action: "template" }),
		});
		expect(again.status).toBe(409);
		const kept = await fetch(`${base}/api/project-commands?folder=${encodeURIComponent(dir)}`).then((r) => r.json()) as { commands: { name: string }[] };
		expect(kept.commands.map((c) => c.name)).toContain("lint");
	});

	it("builds repo map for a project folder", async () => {
		const dir = await makeTempDir("p4-rm-");
		await writeFile(path.join(dir, "top.sv"), "module top(input logic clk); endmodule\n");
		const base = await startServer();

		const res = await fetch(`${base}/api/repo-map?folder=${encodeURIComponent(dir)}`).then((r) => r.json()) as { text: string; totalFiles: number };
		expect(res.totalFiles).toBe(1);
		expect(res.text).toContain("top(clk)");
	});
});
