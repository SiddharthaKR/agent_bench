import path from "node:path";
import type { Workflow } from "../../../src/shared/api.ts";

export interface PerformanceRow { server: string; model: string; ttftMs: number | null; decodeTokensPerSec: number | null }

export function performanceArgs(servers: string[], seconds: number, out: string): string[] {
	return [...servers.flatMap(server => ["--server", server]), "--seconds", String(seconds), "--out", out];
}

export function performanceWorkflow(root: string, dataDir: string): Workflow {
	return {
		id: "model-hardware", name: "Evaluate model and hardware performance",
		task: "Measure one selected model's serving latency, token throughput, prefill and concurrency, then save its scorecard.",
		vars: { servers: "local", seconds: "60" },
		steps: [{ id: "measure", type: "command", name: "Warm up, measure and save model scorecard", command: ["node", path.resolve(root, "node_modules/tsx/dist/cli.mjs"), path.resolve(root, "examples/eval/scripts/perf/dashboard.ts"), "--servers", "{servers}", "--seconds", "{seconds}", "--config-local", path.resolve(dataDir, "config.local.json"), "--out", path.resolve(dataDir, "runs/perf"), "--unique"], timeoutSec: 7200 }],
	};
}

export function performanceSummary(value: unknown): PerformanceRow[] {
	const data = value as { servers?: { name?: unknown; model?: unknown; ttft?: { ok?: boolean; medianMs?: number }; decode?: { ok?: boolean; medianTokPerSec?: number } }[] };
	if (!Array.isArray(data?.servers)) return [];
	return data.servers.filter(server => typeof server.name === "string" && typeof server.model === "string").map(server => ({ server: server.name as string, model: server.model as string,
		ttftMs: server.ttft?.ok && Number.isFinite(server.ttft.medianMs) ? server.ttft.medianMs! : null,
		decodeTokensPerSec: server.decode?.ok && Number.isFinite(server.decode.medianTokPerSec) ? server.decode.medianTokPerSec! : null,
	}));
}
