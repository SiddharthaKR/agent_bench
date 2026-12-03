import type { ResearchEvidencePacket, ResearchPolicy } from "../shared/api.ts";

/** Only read-only search and inspection tools are permitted for research lookups. */
export const ALLOWED_RESEARCH_TOOLS = new Set([
	"web_search",
	"web_fetch",
	"knowledge_search",
	"read_file",
	"repo_map",
	"search_web",
	"ip_search",
	"ip_pins",
	"ip_params",
	"mcp_search",
	"doc_search",
]);

export function selectResearchAgent(tools: readonly string[] = []): "web-research" | "office-research" | "fpga" {
	const set = new Set(tools);
	if (set.has("web_search") || set.has("web_fetch") || set.has("search_web")) return "web-research";
	if (set.has("knowledge_search") || set.has("doc_search") || set.has("mcp_search")) return "office-research";
	return "fpga";
}

export function filterResearchTools(tools: readonly string[] = []): string[] {
	return [...new Set(tools.map((t) => t.trim()).filter((t) => ALLOWED_RESEARCH_TOOLS.has(t)))];
}

export interface ResearchLookupInput {
	policy: ResearchPolicy | "explicit";
	query: string;
	tools?: readonly string[];
	/** When true in "when_needed" mode, project evidence already answers the question so lookup is skipped. */
	knownFacts?: boolean;
	search?: (query: string, tools: string[]) => Promise<{
		available?: boolean;
		findings: string[];
		references: string[];
		unresolved?: string[];
	}>;
}

export async function runWorkflowResearch(input: ResearchLookupInput): Promise<ResearchEvidencePacket> {
	if (input.policy === "off") {
		return {
			status: "skipped",
			reason: "Research policy is Off.",
			sourcesSearched: [],
			findings: [],
			references: [],
			unresolved: [],
		};
	}
	if (input.policy === "when_needed" && input.knownFacts) {
		return {
			status: "skipped",
			reason: "Project facts already sufficient; no lookup needed.",
			sourcesSearched: [],
			findings: [],
			references: [],
			unresolved: [],
		};
	}
	const tools = filterResearchTools(input.tools);
	const query = input.query.trim();
	if (!query || tools.length === 0 || !input.search) {
		return {
			status: "unavailable",
			reason: !query ? "No research query provided." : "No read-only search connector available.",
			sourcesSearched: tools,
			findings: [],
			references: [],
			unresolved: query ? [query] : [],
		};
	}
	const res = await input.search(query, tools);
	if (res.available === false) {
		return {
			status: "unavailable",
			reason: "Configured search connector is unavailable.",
			sourcesSearched: tools,
			findings: [],
			references: [],
			unresolved: res.unresolved ?? [query],
		};
	}
	if (res.findings.length === 0) {
		return {
			status: "empty",
			reason: "No matching source found.",
			sourcesSearched: tools,
			findings: [],
			references: res.references,
			unresolved: res.unresolved ?? [query],
		};
	}
	return {
		status: "found",
		reason: input.policy === "explicit" ? "Explicit research node lookup." : "Project evidence insufficient; lookup ran.",
		sourcesSearched: tools,
		findings: res.findings,
		references: res.references,
		unresolved: res.unresolved ?? [],
	};
}
