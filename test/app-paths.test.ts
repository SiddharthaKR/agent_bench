import path from "node:path";
import { describe, expect, it } from "vitest";
import { appPaths } from "../src/app-paths.ts";

describe("appPaths", () => {
	it("uses the repo directory for everything when not packaged", () => {
		const repoDir = path.resolve("/work/agent-bench");
		const result = appPaths({
			packaged: false,
			resourcesDir: path.resolve("/opt/app/resources"),
			userDataDir: path.resolve("/home/user/.config/Agent Bench"),
			repoDir,
		});
		expect(result).toEqual({
			root: repoDir,
			dataDir: repoDir,
			agentsDirs: [path.join(repoDir, "agents")],
			runsDir: path.join(repoDir, "runs"),
			configLocal: path.join(repoDir, "config.local.json"),
		});
	});

	it("splits read-only resources and writable userData when packaged", () => {
		const resourcesDir = path.resolve("/opt/app/resources");
		const userDataDir = path.resolve("/home/user/.config/Agent Bench");
		const result = appPaths({
			packaged: true,
			resourcesDir,
			userDataDir,
			repoDir: path.resolve("/ignored"),
		});
		expect(result).toEqual({
			root: resourcesDir,
			dataDir: userDataDir,
			agentsDirs: [path.join(userDataDir, "agents"), path.join(resourcesDir, "agents")],
			runsDir: path.join(userDataDir, "runs"),
			configLocal: path.join(userDataDir, "config.local.json"),
		});
	});
});
