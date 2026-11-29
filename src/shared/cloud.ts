/**
 * Shared types and defaults for the private cloud helper (Mode A).
 * Types and pure helpers only: no Node or browser imports.
 */

export type CloudProvider = "copilot-cli" | "gemini" | "github-models";
export type CloudPolicy = "never" | "ask" | "auto";
export type RedactionKind = "modules" | "signals" | "addresses" | "hosts" | "paths" | "parts" | "words";

export type RedactionKinds = Record<RedactionKind, boolean>;

export interface RedactionConfig {
	kinds: RedactionKinds;
	words: string[];
	keep: string[];
}

export interface CopilotCliConfig {
	command?: string;
	args?: string[];
}

export interface GeminiConfig {
	model: string;
	apiKeyEnv?: string;
}

export interface GitHubModelsConfig {
	model: string;
	tokenEnv?: string;
}

export interface CloudConfig {
	enabled?: boolean;
	provider: CloudProvider;
	copilot?: CopilotCliConfig;
	gemini?: GeminiConfig;
	githubModels?: GitHubModelsConfig;
	redaction?: Omit<Partial<RedactionConfig>, "kinds"> & { kinds?: Partial<RedactionKinds> };
}

export interface CloudSettings {
	enabled: boolean;
	provider: CloudProvider;
	redaction: RedactionConfig;
}

export const REDACTION_KIND_LABELS: Record<RedactionKind, string> = {
	modules: "RTL module / entity names",
	signals: "RTL signal / port names",
	addresses: "Register / memory addresses (0x…)",
	hosts: "IP addresses and host names",
	paths: "File paths and folder names",
	parts: "FPGA part numbers",
	words: "Your confidential words",
};

export const DEFAULT_REDACTION_KINDS: RedactionKinds = {
	modules: true,
	signals: true,
	addresses: true,
	hosts: true,
	paths: true,
	parts: true,
	words: true,
};

export const DEFAULT_REDACTION_CONFIG: RedactionConfig = {
	kinds: { ...DEFAULT_REDACTION_KINDS },
	words: [],
	keep: [],
};

function cleanWordList(list: unknown): string[] {
	if (!Array.isArray(list)) return [];
	const seen = new Set<string>();
	const out: string[] = [];
	for (const item of list) {
		if (typeof item !== "string") continue;
		const trimmed = item.trim();
		if (!trimmed) continue;
		const key = trimmed.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		out.push(trimmed);
	}
	return out;
}

export function normalizeRedactionConfig(raw?: CloudConfig["redaction"]): RedactionConfig {
	const kinds: RedactionKinds = { ...DEFAULT_REDACTION_KINDS };
	if (raw?.kinds && typeof raw.kinds === "object") {
		for (const key of Object.keys(DEFAULT_REDACTION_KINDS) as RedactionKind[]) {
			if (typeof raw.kinds[key] === "boolean") kinds[key] = raw.kinds[key]!;
		}
	}
	return {
		kinds,
		words: cleanWordList(raw?.words),
		keep: cleanWordList(raw?.keep),
	};
}
