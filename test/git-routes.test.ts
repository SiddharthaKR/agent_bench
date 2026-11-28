import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createAppServer } from "../src/server/http.ts";
import type { Engine } from "../src/shared/engine.ts";

function hasGit(): boolean {
	try {
		execFileSync("git", ["--version"], { stdio: "ignore" });
		return true;
	} catch {
		return false;
	}
}

const gitAvailable = hasGit();
const tempDirs: string[] = [];

function makeTempDir(prefix = "ab-git-routes-"): string {
	const dir = mkdtempSync(path.join(tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

const dummyEngine: Engine = {
	async config() { return { agents: [], servers: [], defaultFolder: "" }; },
	async createSession() { throw new Error("unused"); },
	async listWorkflows() { return []; },
	async saveWorkflow() {},
	async deleteWorkflow() {},
	async createWorkflowRun() { throw new Error("unused"); },
};

async function startServer() {
	const server = createAppServer(dummyEngine);
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const { port } = server.address() as AddressInfo;
	return {
		base: `http://127.0.0.1:${port}`,
		close: () => new Promise<void>((resolve) => server.close(() => resolve())),
	};
}

afterEach(() => {
	while (tempDirs.length) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

describe("git HTTP routes", () => {
	it.skipIf(!gitAvailable)("returns { repo: false } for non-repo folders", async () => {
		const nonRepo = makeTempDir();
		const { base, close } = await startServer();
		try {
			const res = await fetch(`${base}/api/git/status?folder=${encodeURIComponent(nonRepo)}`);
			expect(res.status).toBe(200);
			expect(await res.json()).toEqual({ repo: false });
		} finally {
			await close();
		}
	});

	it.skipIf(!gitAvailable)("returns status with +/- counts and diff for repo files, and refuses paths outside the project", async () => {
		const repo = makeTempDir();
		execFileSync("git", ["init", "-b", "main"], { cwd: repo, stdio: "ignore" });
		execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repo, stdio: "ignore" });
		execFileSync("git", ["config", "user.name", "Test User"], { cwd: repo, stdio: "ignore" });
		writeFileSync(path.join(repo, "mod.v"), "module top;\nendmodule\n", "utf8");
		execFileSync("git", ["add", "-A"], { cwd: repo, stdio: "ignore" });
		execFileSync("git", ["commit", "-m", "init"], { cwd: repo, stdio: "ignore" });

		writeFileSync(path.join(repo, "mod.v"), "module top;\nwire a;\nendmodule\n", "utf8");
		writeFileSync(path.join(repo, "new.v"), "module sub;\nendmodule\n", "utf8");

		const { base, close } = await startServer();
		try {
			const statusRes = await fetch(`${base}/api/git/status?folder=${encodeURIComponent(repo)}`);
			expect(statusRes.status).toBe(200);
			const status = await statusRes.json() as { repo: boolean; branch: string; files: { path: string; kind: string; added: number; removed: number }[] };
			expect(status.repo).toBe(true);
			expect(status.branch).toBe("main");
			expect(status.files).toEqual(expect.arrayContaining([
				{ path: "mod.v", kind: "M", added: 1, removed: 0 },
				{ path: "new.v", kind: "?", added: 2, removed: 0 },
			]));

			const diffRes = await fetch(`${base}/api/git/diff?folder=${encodeURIComponent(repo)}&path=mod.v`);
			expect(diffRes.status).toBe(200);
			const diffBody = await diffRes.json() as { path: string; diff: string };
			expect(diffBody.path).toBe("mod.v");
			expect(diffBody.diff).toContain("+wire a;");

			const escapeRes = await fetch(`${base}/api/git/diff?folder=${encodeURIComponent(repo)}&path=${encodeURIComponent("../secret.txt")}`);
			expect(escapeRes.status).toBe(400);
		} finally {
			await close();
		}
	});
});
