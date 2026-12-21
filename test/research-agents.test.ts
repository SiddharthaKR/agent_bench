import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadAgent, runAgent } from "../src/agent.ts";
import { readAgentDetail } from "../src/agent-store.ts";
import type { ConnectorsConfig } from "../src/config.ts";

const ROOT = path.resolve(import.meta.dirname, "..");
const AGENTS_DIR = path.join(ROOT, "agents");
const tempDirs: string[] = [];

afterEach(async () => {
	while (tempDirs.length > 0) {
		await rm(tempDirs.pop()!, { recursive: true, force: true });
	}
});

describe("research agents", () => {
	it("omits research tools when connectors are disabled and includes them when enabled", async () => {
		const webOff = await loadAgent(path.join(AGENTS_DIR, "web-research"));
		expect(webOff.agentFile.name).toBe("Web research");
		expect(webOff.specs.map((s) => s.name)).toEqual([]);
		expect(webOff.systemPrompt).not.toContain("- web_search:");
		expect(webOff.systemPrompt).not.toContain("- web_fetch:");

		const officeOff = await loadAgent(path.join(AGENTS_DIR, "office-research"));
		expect(officeOff.agentFile.name).toBe("Office knowledge research");
		expect(officeOff.specs.map((s) => s.name)).toEqual(["read_file", "search_code"]);
		expect(officeOff.systemPrompt).not.toContain("- knowledge_search:");

		const connectors: ConnectorsConfig = {
			searxng: { enabled: true, url: "http://127.0.0.1:8080" },
			webFetch: { enabled: true },
			knowledge: [{ name: "n8n", enabled: true, kind: "search", url: "http://127.0.0.1:5678/hook" }],
		};

		const webOn = await loadAgent(path.join(AGENTS_DIR, "web-research"), { connectors });
		expect(webOn.specs.map((s) => s.name)).toEqual(["web_search", "web_fetch"]);
		expect(webOn.systemPrompt).toContain("- web_search:");
		expect(webOn.systemPrompt).toContain("- web_fetch:");

		const officeOn = await loadAgent(path.join(AGENTS_DIR, "office-research"), { connectors });
		expect(officeOn.specs.map((s) => s.name)).toEqual(["read_file", "search_code", "knowledge_search"]);
		expect(officeOn.systemPrompt).toContain("- knowledge_search:");
	});

	it("keeps web-research and office-research switched off on general and fpga", async () => {
		const general = await readAgentDetail(AGENTS_DIR, "general");
		expect(general.subagents.find((s) => s.id === "web-research")).toEqual({
			id: "web-research",
			name: "Web research",
			enabled: false,
		});
		expect(general.subagents.find((s) => s.id === "office-research")).toEqual({
			id: "office-research",
			name: "Office knowledge research",
			enabled: false,
		});

		const fpga = await readAgentDetail(AGENTS_DIR, "fpga");
		expect(fpga.subagents.find((s) => s.id === "web-research")?.enabled).toBe(false);
		expect(fpga.subagents.find((s) => s.id === "office-research")?.enabled).toBe(false);
		expect(fpga.subagents.find((s) => s.id === "testbench")?.enabled).toBe(true);
		expect(fpga.subagents.find((s) => s.id === "verifier")?.enabled).toBe(true);

		const webDetail = await readAgentDetail(AGENTS_DIR, "web-research");
		expect(webDetail.tools.filter((t) => t.enabled).map((t) => t.name)).toEqual(["web_search", "web_fetch"]);
		const officeDetail = await readAgentDetail(AGENTS_DIR, "office-research");
		expect(officeDetail.tools.filter((t) => t.enabled).map((t) => t.name)).toEqual(["read_file", "search_code", "knowledge_search"]);
	});

	it("runs web-research cleanly with connectors disabled instead of failing", async () => {
		const runsDir = await mkdtemp(path.join(os.tmpdir(), "research-run-"));
		tempDirs.push(runsDir);
		const fakeModelFetch: typeof fetch = async () =>
			new Response(
				[
					'data: {"id":"1","object":"chat.completion.chunk","created":1,"model":"fake","choices":[{"index":0,"delta":{"role":"assistant","content":"Web research is not enabled because no web search or web fetch connector is configured."},"finish_reason":null}]}',
					'data: {"id":"1","object":"chat.completion.chunk","created":1,"model":"fake","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":20,"completion_tokens":15,"total_tokens":35}}',
					"data: [DONE]",
					"",
				].join("\n"),
				{ status: 200, headers: { "Content-Type": "text/event-stream" } },
			);

		const res = await runAgent({
			agentDir: path.join(AGENTS_DIR, "web-research"),
			workspace: ROOT,
			task: "Find the latest AXI4 spec.",
			server: { baseUrl: "http://127.0.0.1:11434/v1", model: "fake" },
			commands: { compile: [], simulate: [] },
			runsDir,
			fetchFn: fakeModelFetch,
		});
		expect(res.reason).toBe("done");
		expect(res.finalText).toContain("not enabled");
	});

	it("tells the General agent it can search the web only when the web tools are on", async () => {
		const web: ConnectorsConfig = { searxng: { enabled: true, url: "http://search.test" }, webFetch: { enabled: true } };
		const on = await loadAgent(path.join(AGENTS_DIR, "general"), { connectors: web });
		expect(on.systemPrompt).toContain("You can search the internet");
		expect(on.promptFor(new Set(["web_search"]))).toContain("You can search the internet");
		const off = await loadAgent(path.join(AGENTS_DIR, "general"));
		expect(off.systemPrompt).not.toContain("You can search the internet");
	});
});
