import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { McpCard, ToolsCard } from "./AgentsScreen.tsx";
import type { McpLibraryInfo, ToolInfo } from "../../../src/shared/agents.ts";

describe("ToolsCard", () => {
	it("groups available tools under Built-in, Research, and Project headings with connector-off and project labels", () => {
		const tools: ToolInfo[] = [
			{ name: "read_file", summary: "Read a file.", enabled: true, group: "built-in" },
			{ name: "repo_map", summary: "Show a map.", enabled: false, group: "built-in" },
			{ name: "net_iperf", summary: "Run iperf3.", enabled: false, group: "built-in", subgroup: "network" },
			{ name: "web_search", summary: "Search web.", enabled: false, group: "research", connectorEnabled: true },
			{ name: "web_fetch", summary: "Fetch page.", enabled: false, group: "research", connectorEnabled: false },
			{ name: "sim", summary: "Run simulation.", enabled: false, group: "project" },
		];
		const html = renderToStaticMarkup(<ToolsCard tools={tools} onChange={() => {}} />);
		expect(html).toContain('label="Built-in"');
		expect(html).toContain("Network");
		expect(html).toContain("net_iperf");
		expect(html).toContain('label="Research"');
		expect(html).toContain('label="Project"');
		expect(html).toContain("repo_map");
		expect(html).toContain("web_search: Search web.");
		expect(html).toContain("web_fetch (connector off)");
		expect(html).toContain("sim (project)");
	});
});

describe("McpCard", () => {
	it("labels attached servers as from library or only this agent and lists library servers with known tool counts", () => {
		const library: McpLibraryInfo[] = [
			{ name: "docs", command: "node", args: ["docs.js"], enabled: true },
			{ name: "lint", command: "python", args: ["-m", "lint"], enabled: true },
		];
		const html = renderToStaticMarkup(
			<McpCard
				agentId="fpga"
				servers={[
					{ name: "docs", use: "docs", command: "node", args: ["docs.js"], enabled: true },
					{ name: "local_only", command: "node", args: ["local.js"], enabled: true },
				]}
				onChange={() => {}}
				initialLibrary={library}
				initialMode="library"
				initialDiscovered={{ docs: [{ name: "search", description: "Search" }, { name: "read", description: "Read" }] }}
			/>,
		);
		expect(html).toContain("from library");
		expect(html).toContain("only this agent");
		expect(html).toContain("+ Add MCP");
		expect(html).toContain("New MCP server…");
		expect(html).toContain("docs.js");
		expect(html).toContain("2 tools");
		expect(html).toContain("lint");
		expect(html).toContain("python -m lint");
	});
});
