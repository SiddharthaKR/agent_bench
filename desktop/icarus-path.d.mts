export interface ToolPathOptions {
	platform?: NodeJS.Platform;
	pathApi?: typeof import("node:path").win32;
	exists?: (path: string) => boolean;
	listDir?: (path: string) => string[];
}

export function withBundledTools(env: NodeJS.ProcessEnv | undefined, toolsDir: string, options?: Omit<ToolPathOptions, "listDir">): NodeJS.ProcessEnv;

export function withIcarusOnPath(env?: NodeJS.ProcessEnv, options?: ToolPathOptions): NodeJS.ProcessEnv;
