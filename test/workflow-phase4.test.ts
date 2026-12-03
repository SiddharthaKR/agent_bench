import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { filterResearchTools, runWorkflowResearch, selectResearchAgent } from "../src/research/workflow-research.ts";
import { createWorkflowRun } from "../src/workflow.ts";
import type { Workflow } from "../src/shared/api.ts";
import type { Exec } from "../src/types.ts";

const tempDirs: string[] = [];

function makeTempDir(): string {
	const dir = mkdtempSync(path.join(tmpdir(), "ab-wf-p4-"));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	while (tempDirs.length) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

async function waitDone(run: ReturnType<typeof createWorkflowRun>) {
	if (["done", "failed", "stopped", "paused"].includes(run.state.status)) return run.state;
	return await new Promise<typeof run.state>((resolve) => {
		const off = run.subscribe((event) => {
			if (event.type === "state" && ["done", "failed", "stopped", "paused"].includes(event.state.status)) {
				off();
				resolve(event.state);
			}
		});
	});
}

describe("Phase 4 optional read-only research", () => {
	it("verifies Off, When needed (known vs unknown facts), empty, and unavailable states", async () => {
		let searchCalls = 0;
		const fixtureSearch = async (query: string) => {
			searchCalls++;
			if (query.includes("known_missing")) return { findings: [], references: [] };
			return { findings: ["CLKOUT0_DIVIDE_F = 4.0"], references: ["docs/rfdc-clocks.md"] };
		};

		// 1. Off (default)
		const off = await runWorkflowResearch({ policy: "off", query: "RFDC clock", tools: ["search_web"], search: fixtureSearch });
		expect(off.status).toBe("skipped");
		expect(searchCalls).toBe(0);

		// 2. When needed with known facts -> skipped, no lookup
		const skippedKnown = await runWorkflowResearch({ policy: "when_needed", query: "RFDC clock", tools: ["read_file"], knownFacts: true, search: fixtureSearch });
		expect(skippedKnown.status).toBe("skipped");
		expect(searchCalls).toBe(0);

		// 3. When needed with insufficient project facts -> found
		const found = await runWorkflowResearch({ policy: "when_needed", query: "RFDC clock", tools: ["read_file", "search_web"], knownFacts: false, search: fixtureSearch });
		expect(found.status).toBe("found");
		expect(found.references).toEqual(["docs/rfdc-clocks.md"]);
		expect(searchCalls).toBe(1);

		// 4. No matching source -> empty
		const empty = await runWorkflowResearch({ policy: "explicit", query: "known_missing param", tools: ["search_web"], search: fixtureSearch });
		expect(empty.status).toBe("empty");

		// 5. Unavailable connector / write tools stripped + agent routing
		expect(filterResearchTools(["write_file", "replace_lines", "run_shell", "ip_search"])).toEqual(["ip_search"]);
		expect(selectResearchAgent(["web_search", "web_fetch"])).toBe("web-research");
		expect(selectResearchAgent(["knowledge_search", "read_file"])).toBe("office-research");
		expect(selectResearchAgent(["ip_pins"])).toBe("fpga");
		const unavail = await runWorkflowResearch({ policy: "explicit", query: "IP pins", tools: ["write_file"] });
		expect(unavail.status).toBe("unavailable");
	});

	it("runs an explicit read-only research node in a workflow without modifying project files", async () => {
		const workspace = makeTempDir();
		writeFileSync(path.join(workspace, "design.sv"), "module top; endmodule\n");

		const wf: Workflow = {
			id: "research-wf",
			name: "Research workflow",
			task: "",
			vars: { ip: "usp_rf_data_converter" },
			steps: [
				{ id: "lookup", name: "Check IP docs", type: "research", query: "Check {ip} clock pins", tools: ["ip_pins", "search_web"] },
			],
		};

		const okExec: Exec = async () => ({ code: 0, stdout: "PASS", stderr: "", timedOut: false, notFound: false });
		const run = createWorkflowRun("res-run", wf, "", {
			workspace,
			exec: okExec,
			runAgent: async () => ({ ok: true, text: "ok" }),
			runResearch: async (_step, query, tools) => await runWorkflowResearch({
				policy: "explicit",
				query,
				tools,
				search: async () => ({ findings: ["adc0_clk_p/n differential pair"], references: ["pg269-rfdc.pdf"] }),
			}),
		});
		run.start();
		const final = await waitDone(run);
		expect(final.status).toBe("done");
		expect(final.steps[0]?.research).toMatchObject({
			status: "found",
			sourcesSearched: ["ip_pins", "search_web"],
			references: ["pg269-rfdc.pdf"],
		});
		expect(readFileSync(path.join(workspace, "design.sv"), "utf8")).toBe("module top; endmodule\n");
	});
});
