export interface BundledTool {
	name: string;
	version: string;
	license: string;
	url: string;
	sha256: string;
	files?: Record<string, string>;
	licenses: string[];
	deb?: boolean;
	source?: string;
}

export const TOOLS: { win32: BundledTool[]; linux: BundledTool[] };

export function download(tool: Pick<BundledTool, "name" | "url" | "sha256">, dir: string): Promise<string>;

/** Bundles what it can. Tools that could not be fetched are listed in `<out>.missing.txt`; the file is absent when none is missing. */
export function fetchTools(platform?: string, out?: string, tools?: BundledTool[]): Promise<string>;
