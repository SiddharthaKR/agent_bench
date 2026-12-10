// Validate a specification and print its requirements and findings. Exits non-zero when design generation is blocked.
//   npx tsx examples/autonomous/scripts/requirements.ts --benchmark led-pattern [--out <folder>]
//   npx tsx examples/autonomous/scripts/requirements.ts --run runs/autonomous/led-pattern-001
// Writes requirements.json (requirements, hash, findings) into --out, or next to manifest.json for --run.
import { parseArgs } from "node:util";
import path from "node:path";
import { mkdir } from "node:fs/promises";
import { analyzeBenchmark, analyzeRun, renderAnalysis, writeRequirements } from "../../../src/autonomous/analyze.ts";

const { values } = parseArgs({ options: { benchmark: { type: "string" }, run: { type: "string" }, out: { type: "string" } } });
if (!values.benchmark === !values.run) {
	console.error("Usage: requirements.ts (--benchmark <id> [--out <folder>] | --run <run folder>)");
	process.exit(2);
}
let analysis, outDir: string | undefined;
if (values.run) {
	outDir = path.resolve(values.run);
	analysis = await analyzeRun(outDir);
} else {
	if (!/^[a-z0-9-]+$/.test(values.benchmark!)) throw new Error("Benchmark id must be lowercase letters, digits and dashes.");
	analysis = await analyzeBenchmark(path.resolve(import.meta.dirname, "..", values.benchmark!));
	if (values.out) { outDir = path.resolve(values.out); await mkdir(outDir, { recursive: true }); }
}
console.log(renderAnalysis(analysis));
if (outDir) console.log(`Wrote ${await writeRequirements(outDir, analysis)}`);
if (analysis.status !== "ready") process.exit(3);
