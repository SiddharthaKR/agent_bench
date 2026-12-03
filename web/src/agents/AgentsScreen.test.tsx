import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { McpCard, SkillsPicker, ToolsCard } from "./AgentsScreen.tsx";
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
		expect(html).toContain('aria-label="Search tools"');
		expect(html).toContain('aria-label="Enabled tools"');
		expect(html).toContain('aria-label="Available tools"');
		expect(html).toContain("Built-in");
		expect(html).toContain("Network");
		expect(html).toContain("net_iperf");
		expect(html).toContain("Research");
		expect(html).toContain("Project");
		expect(html).toContain("repo_map");
		expect(html).toContain('aria-label="Enable tool web_search"');
		expect(html).toContain("(connector off)");
		expect(html).toContain('aria-label="Enable tool sim"');
	});
});

it("makes a global skill available to enable without offering an agent-local editor", () => {
	const html = renderToStaticMarkup(<SkillsPicker skills={[
		{ name: "shared-rules", description: "Shared", always: false, enabled: false, global: true },
		{ name: "local-rules", description: "Local", always: true, enabled: true },
	]} onChange={() => {}} onEdit={() => {}} />);
	expect(html).toContain('aria-label="Search skills"');
	expect(html).toContain('aria-label="Available skills"');
	expect(html).toContain("Global library");
	expect(html).toContain('aria-label="Enable skill shared-rules"');
	expect(html).not.toContain('aria-label="Edit skill shared-rules"');
	expect(html).toContain('aria-label="Edit skill local-rules"');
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

	it("renders server url instead of command/args and offers command or url transport in the form", () => {
		const library: McpLibraryInfo[] = [
			{ name: "ross_docs", command: "", args: [], url: "http://127.0.0.1:8080/mcp/doc-search", enabled: true },
		];
		const html = renderToStaticMarkup(
			<McpCard
				agentId="fpga"
				servers={[
					{ name: "ross_docs", use: "ross_docs", command: "", args: [], url: "http://127.0.0.1:8080/mcp/doc-search", enabled: true },
				]}
				onChange={() => {}}
				initialLibrary={library}
				initialMode="form"
			/>,
		);
		expect(html).toContain("http://127.0.0.1:8080/mcp/doc-search");
		expect(html).toContain("Local command");
		expect(html).toContain("Web address (URL)");
	});
});
