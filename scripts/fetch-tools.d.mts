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

export function fetchTools(platform?: string, out?: string): Promise<string>;
