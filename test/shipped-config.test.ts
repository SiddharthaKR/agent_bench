import path from "node:path";
import { expect, it } from "vitest";
import { loadConfig } from "../src/config.ts";
import { isResearchToolEnabled } from "../src/tools/research/index.ts";

it("shipped config.json turns on office web search through connectors", async () => {
	const root = path.join(import.meta.dirname, "..");
	const config = await loadConfig(root, path.join(root, "no-such-config.local.json"));
	expect(config.connectors?.searxng).toEqual({ enabled: true, url: "http://172.20.1.157:8080" });
	expect(isResearchToolEnabled("web_search", config.connectors)).toBe(true);
	expect(isResearchToolEnabled("web_fetch", config.connectors)).toBe(true);
});
