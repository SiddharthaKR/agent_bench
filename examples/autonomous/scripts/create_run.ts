// Create an isolated, validated clean-start run folder from a development benchmark.
//   npx tsx examples/autonomous/scripts/create_run.ts --benchmark led-pattern --out runs/autonomous/led-pattern-001
import { parseArgs } from "node:util";
import path from "node:path";
import { createRun } from "../../../src/autonomous/create-run.ts";

const { values } = parseArgs({ options: { benchmark: { type: "string" }, out: { type: "string" } } });
if (!values.benchmark || !values.out) {
	console.error("Usage: create_run.ts --benchmark <id> --out <new folder>");
	process.exit(2);
}
if (!/^[a-z0-9-]+$/.test(values.benchmark)) throw new Error("Benchmark id must be lowercase letters, digits and dashes.");
const benchmarkDir = path.resolve(import.meta.dirname, "..", values.benchmark);
const result = await createRun({ benchmarkDir, outDir: path.resolve(values.out) });
console.log(`Run folder:  ${result.runDir}`);
console.log(`Workspace:   ${result.workspace}`);
console.log(`Manifest:    ${result.manifestPath}`);
console.log(`Input hash:  ${result.manifest.inputHash}`);
console.log(`Repeat with: ${result.command}`);
if (!result.valid) {
	for (const v of result.violations) console.error(`INVALID START ${v.kind}: ${v.path} (${v.detail})`);
	for (const g of result.manifest.blockingGaps) console.error(`BLOCKED ${g}`);
	process.exit(3);
}
console.log("Start validated: only the allowed inputs are present.");
