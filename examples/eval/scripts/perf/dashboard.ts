import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { loadConfig } from "../../../../src/config.ts";
// @ts-expect-error Existing JavaScript benchmark module.
import { runPerfBenchmark } from "./llm_perf.mjs";
import { performanceSummary } from "../../src/performance.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const { values } = parseArgs({ options: { server: { type: "string", multiple: true }, servers: { type: "string" }, seconds: { type: "string", default: "60" }, out: { type: "string" }, "config-local": { type: "string" }, unique: { type: "boolean" } } });
const names = [...new Set([...(values.server ?? []), ...(values.servers ?? "").split(/[\s,]+/).filter(Boolean)])];
const seconds = Number(values.seconds);
if (!names.length || names.length > 8 || !Number.isInteger(seconds) || seconds < 1 || seconds > 3600) throw Error("Choose 1–8 servers and a request timeout from 1 to 3600 seconds.");
const config = await loadConfig(root, values["config-local"] ?? process.env.AGENT_BENCH_CONFIG_LOCAL);
const modelOverrides = JSON.parse(process.env.AGENT_BENCH_MODEL_OVERRIDES ?? "{}") as Record<string, unknown>;
const servers = names.map(name => { const server = config.servers[name]; if (!server) throw Error(`Unknown model server: ${name}`); const model = typeof modelOverrides[name] === "string" ? modelOverrides[name] as string : server.model; return { ...server, model, name }; });
const base = path.resolve(values.out ?? path.join(root, "runs/perf"));
const outDir = values.unique ? path.join(base, new Date().toISOString().replace(/[:.]/g, "-")) : base;
console.log(`Model and hardware performance: ${names.join(", ")}. One repeat; 1k-token prefill; concurrency 1 and 2; timeout ${seconds}s per request.`);
console.log("Hardware measurements describe the model endpoint and its serving stack. Coding correctness is scored separately under Model quality.");
const results = await runPerfBenchmark({ servers, repeats: 1, timeoutMs: seconds * 1000, prefillSizes: [1000], concurrencyLevels: [1, 2], outDir });
const rows = performanceSummary(results);
for (const row of rows) console.log(`${row.server} (${row.model}): TTFT ${row.ttftMs === null ? "unavailable" : `${row.ttftMs.toFixed(1)} ms`}; decode ${row.decodeTokensPerSec === null ? "unavailable" : `${row.decodeTokensPerSec.toFixed(1)} tokens/s`}`);
console.log(`Saved report.html, report.md, results.csv and results.json to ${outDir}`);
if (!rows.some(row => row.ttftMs !== null || row.decodeTokensPerSec !== null)) process.exitCode = 1;
