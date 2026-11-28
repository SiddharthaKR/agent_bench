import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ToolsCard } from "./AgentsScreen.tsx";
import type { ToolInfo } from "../../../src/shared/agents.ts";

describe("ToolsCard", () => {
	it("groups available tools under Built-in, Research, and Project headings with connector-off and project labels", () => {
		const tools: ToolInfo[] = [
			{ name: "read_file", summary: "Read a file.", enabled: true, group: "built-in" },
			{ name: "repo_map", summary: "Show a map.", enabled: false, group: "built-in" },
			{ name: "web_search", summary: "Search web.", enabled: false, group: "research", connectorEnabled: true },
			{ name: "web_fetch", summary: "Fetch page.", enabled: false, group: "research", connectorEnabled: false },
			{ name: "sim", summary: "Run simulation.", enabled: false, group: "project" },
		];
		const html = renderToStaticMarkup(<ToolsCard tools={tools} onChange={() => {}} />);
		expect(html).toContain('label="Built-in"');
		expect(html).toContain('label="Research"');
		expect(html).toContain('label="Project"');
		expect(html).toContain("repo_map");
		expect(html).toContain("web_search: Search web.");
		expect(html).toContain("web_fetch (connector off)");
		expect(html).toContain("sim (project)");
	});
});
