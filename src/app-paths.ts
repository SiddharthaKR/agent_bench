import path from "node:path";

export interface AppPathsInput {
	packaged: boolean;
	resourcesDir: string;
	userDataDir: string;
	repoDir: string;
}

export interface AppPaths {
	root: string;
	dataDir: string;
	agentsDirs: string[];
	runsDir: string;
	configLocal: string;
}

/** Resolves read-only shipped paths vs writable user-data paths. */
export function appPaths({ packaged, resourcesDir, userDataDir, repoDir }: AppPathsInput): AppPaths {
	if (!packaged) {
		return {
			root: repoDir,
			dataDir: repoDir,
			agentsDirs: [path.join(repoDir, "agents")],
			runsDir: path.join(repoDir, "runs"),
			configLocal: path.join(repoDir, "config.local.json"),
		};
	}
	return {
		root: resourcesDir,
		dataDir: userDataDir,
		agentsDirs: [path.join(userDataDir, "agents"), path.join(resourcesDir, "agents")],
		runsDir: path.join(userDataDir, "runs"),
		configLocal: path.join(userDataDir, "config.local.json"),
	};
}
