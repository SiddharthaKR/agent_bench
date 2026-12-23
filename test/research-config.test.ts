import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadConfig, resolveConnectorHeaders } from "../src/config.ts";

const tempDirs: string[] = [];

async function makeTempRoot(shared: unknown, local?: unknown): Promise<string> {
	const dir = await mkdtemp(path.join(os.tmpdir(), "research-cfg-"));
	tempDirs.push(dir);
	await writeFile(path.join(dir, "config.json"), JSON.stringify(shared), "utf8");
	if (local !== undefined) {
		await writeFile(path.join(dir, "config.local.json"), JSON.stringify(local), "utf8");
	}
	return dir;
}

afterEach(async () => {
	while (tempDirs.length > 0) {
		await rm(tempDirs.pop()!, { recursive: true, force: true });
	}
});

describe("connectors config", () => {
	it("defaults all connectors to disabled when omitted", async () => {
		const root = await makeTempRoot({ servers: {}, commands: { compile: [], simulate: [] } });
		const cfg = await loadConfig(root);
		expect(cfg.connectors).toEqual({
			searxng: { enabled: false },
			webFetch: { enabled: false },
			knowledge: [],
			learnHarness: { enabled: false },
			library: { dir: path.join(root, "knowledge") },
		});
	});

	it("merges shared and local connectors with local winning", async () => {
		const root = await makeTempRoot(
			{
				servers: {},
				commands: { compile: [], simulate: [] },
				connectors: {
					searxng: { enabled: false, url: "http://shared:8080" },
					webFetch: { enabled: false, maxChars: 4000 },
					knowledge: [
						{ name: "n8n", enabled: false, kind: "search", url: "https://n8n.local/hook", answerPath: "answer" },
						{ name: "enterprise", enabled: false, kind: "search", url: "https://rag.local/search" },
					],
					learnHarness: { enabled: false, url: "http://localhost:3000" },
				},
			},
			{
				connectors: {
					searxng: { enabled: true },
					webFetch: { enabled: true, maxChars: 2500 },
					knowledge: [
						{ name: "n8n", enabled: true, headers: { Authorization: "$ENV:N8N_TOKEN" } },
						{ name: "extra", enabled: true, kind: "search", url: "https://extra.local/q" },
					],
					learnHarness: { enabled: true, headers: { Cookie: "lh_session=abc" } },
				},
			},
		);
		const cfg = await loadConfig(root);
		expect(cfg.connectors?.searxng).toEqual({ enabled: true, url: "http://shared:8080" });
		expect(cfg.connectors?.webFetch).toEqual({ enabled: true, maxChars: 2500 });
		expect(cfg.connectors?.learnHarness).toEqual({
			enabled: true,
			url: "http://localhost:3000",
			headers: { Cookie: "lh_session=abc" },
		});
		expect(cfg.connectors?.knowledge).toEqual([
			{
				name: "n8n",
				enabled: true,
				kind: "search",
				url: "https://n8n.local/hook",
				answerPath: "answer",
				headers: { Authorization: "$ENV:N8N_TOKEN" },
			},
			{
				name: "enterprise",
				enabled: false,
				kind: "search",
				url: "https://rag.local/search",
			},
			{
				name: "extra",
				enabled: true,
				kind: "search",
				url: "https://extra.local/q",
			},
		]);
	});

	it("resolves $ENV:NAME headers and throws on missing env vars", () => {
		const resolved = resolveConnectorHeaders(
			{ Authorization: "$ENV:API_KEY", "X-Custom": "plain" },
			{ API_KEY: "secret-123" },
		);
		expect(resolved).toEqual({ Authorization: "secret-123", "X-Custom": "plain" });
		expect(() => resolveConnectorHeaders({ Authorization: "$ENV:MISSING_KEY" }, {})).toThrow("MISSING_KEY");
	});
});
