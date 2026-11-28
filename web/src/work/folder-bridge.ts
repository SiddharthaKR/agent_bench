export interface AgentBenchBridge {
	isApp: boolean;
	chooseFolder: () => Promise<string | null>;
}

export interface BridgeHost {
	agentBench?: AgentBenchBridge;
}

/** True only when running inside the desktop app with the preload bridge. */
export function hasFolderBridge(host: BridgeHost | undefined = typeof window !== "undefined" ? (window as unknown as BridgeHost) : undefined): boolean {
	return host?.agentBench?.isApp === true && typeof host.agentBench.chooseFolder === "function";
}

export async function pickFolder(host: BridgeHost | undefined = typeof window !== "undefined" ? (window as unknown as BridgeHost) : undefined): Promise<string | null> {
	if (!hasFolderBridge(host)) return null;
	return host!.agentBench!.chooseFolder();
}
