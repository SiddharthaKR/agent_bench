import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.ts";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
	const dir = await mkdtemp(path.join(os.tmpdir(), "ab-hosts-cfg-"));
	tempDirs.push(dir);
	return dir;
}

afterEach(async () => {
	while (tempDirs.length > 0) {
		await rm(tempDirs.pop()!, { recursive: true, force: true });
	}
});

describe("hosts config loading and merging", () => {
	it("merges hosts from config.json and config.local.json by name, with local winning", async () => {
		const root = await makeTempDir();
		await writeFile(path.join(root, "config.json"), JSON.stringify({
			servers: {},
			commands: { compile: [], simulate: [] },
			hosts: {
				serverA: { ssh: "lab-a", role: "sender", allow: ["ethtool -K"] },
				local: { role: "dut" },
			},
		}));
		await writeFile(path.join(root, "config.local.json"), JSON.stringify({
			hosts: {
				serverA: { ssh: "my-lab-a" },
				bf3: { ssh: "bf3-oob", role: "dpu", allow: ["doca_flow"] },
			},
		}));
		const config = await loadConfig(root);
		expect(config.hosts).toEqual({
			serverA: { ssh: "my-lab-a", role: "sender", allow: ["ethtool -K"] },
			local: { role: "dut" },
			bf3: { ssh: "bf3-oob", role: "dpu", allow: ["doca_flow"] },
		});
	});

	it("rejects any host entry that stores a password", async () => {
		const root = await makeTempDir();
		await writeFile(path.join(root, "config.json"), JSON.stringify({
			servers: {},
			commands: { compile: [], simulate: [] },
		}));
		await writeFile(path.join(root, "config.local.json"), JSON.stringify({
			hosts: {
				serverA: { ssh: "lab-a", password: "secret" },
			},
		}));
		await expect(loadConfig(root)).rejects.toThrow(/password/i);
	});
});
