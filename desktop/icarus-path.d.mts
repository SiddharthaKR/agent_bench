export interface ToolPathOptions {
	platform?: NodeJS.Platform;
	pathApi?: typeof import("node:path").win32;
	exists?: (path: string) => boolean;
	listDir?: (path: string) => string[];
}

export function withIcarusOnPath(env?: NodeJS.ProcessEnv, options?: ToolPathOptions): NodeJS.ProcessEnv;
