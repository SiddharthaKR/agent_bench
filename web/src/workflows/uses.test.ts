import { describe, expect, it } from "vitest";
import type { AgentDetail } from "../../../src/shared/agents.ts";
import type { Workflow } from "../../../src/shared/api.ts";
import { describeWorkflowUses } from "./uses.ts";

function makeAgent(overrides: Partial<AgentDetail> = {}): AgentDetail {
	return {
		id: "rtl",
		name: "RTL Designer",
		prompt: "",
		tools: [
			{ name: "read_file", summary: "Read", enabled: true },
			{ name: "edit_file", summary: "Edit", enabled: true },
			{ name: "run_command", summary: "Run", enabled: false },
		],
		skills: [
			{ name: "core-style", description: "Always on", always: true, enabled: false },
			{ name: "sv-lint", description: "Enabled skill", always: false, enabled: true },
			{ name: "extra-debug", description: "Disabled by default", always: false, enabled: false },
			{ name: "suppressed", description: "Enabled then excluded", always: false, enabled: true },
		],
		subagents: [
			{ id: "sim", name: "Sim Helper", enabled: true },
			{ id: "doc", name: "Doc Helper", enabled: false },
		],
		mcp: [
			{ name: "vivado", command: "vivado-mcp", args: [], enabled: true },
			{ name: "broken-mcp", command: "", args: [], enabled: true, use: "broken-mcp", missing: true },
			{ name: "excluded-mcp", command: "x", args: [], enabled: true },
			{ name: "disabled-mcp", command: "y", args: [], enabled: false },
		],
		maxTurns: 20,
		maxSeconds: null,
		smallFileLines: 0,
		trimContext: true,
		promptChars: 0,
		...overrides,
	};
}

describe("describeWorkflowUses", () => {
	it("computes effective skills, MCP servers with missing marked, helpers, reference context, and tools", () => {
		const agent = makeAgent();
		const workflow: Workflow = {
			id: "wf-1",
			name: "RTL Flow",
			task: "",
			vars: {},
			steps: [
				{
					id: "s1",
					name: "Implement",
					type: "agent",
					agent: "rtl",
					task: "Write code",
					skills: ["extra-debug", "sv-lint"],
					excludedSkills: ["suppressed"],
					excludedMcpServers: ["excluded-mcp"],
					referenceContext: { kind: "rag", source: "axi-spec.pdf", text: "..." },
				},
				{
					id: "s2",
					name: "Review",
					type: "agent",
					agent: "rtl",
					task: "Check",
					tools: ["read_file"],
					onFail: { goTo: "s1", maxRounds: 4 },
				},
			],
		};

		const result = describeWorkflowUses(workflow, [agent]);
		expect(result).toHaveLength(2);

		expect(result[0]).toMatchObject({
			stepNumber: 1,
			name: "Implement",
			type: "agent",
			agentId: "rtl",
			agentName: "RTL Designer",
			agentFound: true,
			skills: ["core-style", "sv-lint", "extra-debug"],
			mcpServers: ["vivado", "broken-mcp (missing)"],
			tools: ["read_file", "edit_file"],
			helpers: ["Sim Helper"],
			reference: "Reference: rag from axi-spec.pdf",
		});

		expect(result[1]).toMatchObject({
			stepNumber: 2,
			name: "Review",
			tools: ["read_file"],
			onFail: "If it fails: back to step 1, at most 4 rounds",
		});
	});

	it("describes raw, judge, research, command, and other step types", () => {
		const workflow: Workflow = {
			id: "wf-2",
			name: "Eval Flow",
			task: "",
			vars: {},
			steps: [
				{ id: "r1", name: "Lookup", type: "research", query: "reset", tools: ["read_file", "repo_map"] },
				{ id: "c1", name: "Sim", type: "command", projectCommand: "sim" },
				{ id: "c2", name: "Lint", type: "command", command: ["verilator", "--lint-only", "top.sv"] },
				{ id: "raw1", name: "Raw", type: "raw" },
				{ id: "j1", name: "Judge", type: "judge" },
				{ id: "p1", name: "Plot", type: "csv_plot", path: "out.csv", columns: ["v"] },
			],
		};

		const result = describeWorkflowUses(workflow, []);
		expect(result[0]).toMatchObject({ summary: "Read-only search", tools: ["read_file", "repo_map"] });
		expect(result[1]).toMatchObject({ command: "sim" });
		expect(result[2]).toMatchObject({ command: "verilator --lint-only top.sv" });
		expect(result[3]).toMatchObject({ summary: "Raw model answer: one reply, no tools" });
		expect(result[4]).toMatchObject({ summary: "Hidden VerilogEval judge: compiles and simulates with the test the agent never sees" });
		expect(result[5]).toMatchObject({ summary: "csv_plot" });
	});

	it("handles an agent id not present in the agents list", () => {
		const workflow: Workflow = {
			id: "wf-3",
			name: "Missing Agent",
			task: "",
			vars: {},
			steps: [
				{
					id: "s1",
					name: "Step",
					type: "agent",
					agent: "unknown-agent",
					task: "Do work",
					skills: ["manual-skill"],
					excludedSkills: ["ignored"],
					tools: ["read_file"],
				},
			],
		};

		const result = describeWorkflowUses(workflow, [makeAgent()]);
		expect(result[0]).toMatchObject({
			agentId: "unknown-agent",
			agentFound: false,
			skills: ["manual-skill"],
			mcpServers: [],
			tools: ["read_file"],
			helpers: [],
		});
		expect(result[0]?.agentName).toBeUndefined();
	});
});
