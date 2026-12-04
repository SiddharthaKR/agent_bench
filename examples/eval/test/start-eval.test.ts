import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { startServer } from "../../../src/server/main.ts";

// Keep the HTTP route real while avoiding a dataset or model dependency.
vi.mock("../src/eval-run.ts", () => ({
	createEvalRun: (id: string) => ({ id, start: () => {}, stop: () => {}, subscribe: () => () => {} }),
}));

it("validates an enabled global skill using the app data agent override", async () => {
	const dataDir = await mkdtemp(path.join(os.tmpdir(), "eval-global-skill-"));
	try {
		for (const folder of ["workflows", "agents/fpga", "skills"]) await mkdir(path.join(dataDir, folder), { recursive: true });
		await writeFile(path.join(dataDir, "config.local.json"), JSON.stringify({
			servers: { fixture: { model: "fixture", baseUrl: "http://localhost" } },
			mcpServers: [{ name: "fixture_docs", url: "http://127.0.0.1:19090/mcp", enabled: true }],
		}));
		await writeFile(path.join(dataDir, "agents/fpga/agent.json"), JSON.stringify({ name: "FPGA fixture", tools: [], skills: ["global-eval"], mcp: [{ use: "fixture_docs", enabled: true }] }));
		await writeFile(path.join(dataDir, "skills/global-eval.md"), "---\nname: global-eval\ndescription: Evaluation fixture\nalways: false\n---\nFixture text.\n");
		await writeFile(path.join(dataDir, "workflows/global-eval.json"), JSON.stringify({ id: "global-eval", name: "Global skill fixture", task: "fixture", vars: {}, steps: [{ id: "agent", name: "Agent", type: "agent", agent: "fpga", skills: ["global-eval"] }, { id: "judge", name: "Score", type: "judge" }] }));
		const handle = await startServer({ root: process.cwd(), dataDir, port: 0, host: "127.0.0.1", folder: dataDir });
		try {
			const response = await fetch(`${handle.url}/api/verilog-eval/runs`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ server: "fixture", workflowId: "global-eval", problems: ["sample"] }) });
			expect(response.status, await response.text()).toBe(200);
			const post = (serverName: string) => fetch(`${handle.url}/api/verilog-eval/runs`, {
				method: "POST", headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ server: "fixture", workflowId: "global-eval", problems: ["sample"], comparison: { kind: "mcp", stepId: "agent", serverName } }),
			});
			const compared = await post("fixture_docs");
			expect(compared.status, await compared.text()).toBe(200);
			expect((await post("unknown")).status).toBe(400);
		} finally { await handle.close(); }
	} finally { await rm(dataDir, { recursive: true, force: true }); }
});

it("starts an eval with a server defined only in the data directory", async () => {
	const dataDir = await mkdtemp(path.join(os.tmpdir(), "eval-start-"));
	try {
		await writeFile(path.join(dataDir, "config.local.json"), JSON.stringify({
			servers: { fixture: { model: "fixture", baseUrl: "http://localhost" } },
		}));
		const handle = await startServer({ root: process.cwd(), dataDir, port: 0, host: "127.0.0.1", folder: dataDir });
		try {
			const response = await fetch(`${handle.url}/api/verilog-eval/runs`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ server: "fixture", workflowId: "verilog-raw", problems: ["sample"] }),
			});
			const result = await response.json() as { id?: string };
			expect(response.status, JSON.stringify(result)).toBe(200);
			expect(result.id).toEqual(expect.any(String));
		} finally {
			await handle.close();
		}
	} finally {
		await rm(dataDir, { recursive: true, force: true });
	}
});
