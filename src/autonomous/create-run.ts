import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { resolveInWorkspace } from "../tools/paths.ts";
import { blockingGaps, buildManifest, sha256, validateCleanStart, type AllowedInput, type BenchmarkSpec, type BoardFacts, type CleanStartManifest, type StartViolation } from "./clean-start.ts";

/** Toolchain versions found now. Vivado is read from its install path: starting it takes too long for a start check. */
export function discoverTools(): Record<string, string> {
	const tools: Record<string, string> = { node: process.version };
	const iverilog = ["iverilog", "C:/iverilog/bin/iverilog.exe"].map(c => spawnSync(c, ["-V"], { encoding: "utf8", windowsHide: true })).find(r => r.status === 0);
	tools.iverilog = iverilog ? String(iverilog.stdout).split(/\r?\n/, 1)[0]!.trim() : "unavailable";
	const roots = ["C:/AMDDesignTools", "C:/Xilinx", "/tools/Xilinx"];
	const found = roots.flatMap(r => existsSync(r) ? readdirSync(r).filter(v => /^\d{4}\.\d$/.test(v) && existsSync(join(r, v, "Vivado"))) : []).sort();
	tools.vivado = found.length ? found[found.length - 1]! : "unavailable";
	return tools;
}

export interface CreateRunResult { runDir: string; workspace: string; manifestPath: string; manifest: CleanStartManifest; valid: boolean; violations: StartViolation[]; command: string }

/** Copy only the benchmark's allowed inputs into a fresh run folder, write the manifest next to (not inside) the workspace, then validate. */
export async function createRun(options: { benchmarkDir: string; outDir: string; tools?: Record<string, string>; now?: Date; model?: CleanStartManifest["modelSettings"] }): Promise<CreateRunResult> {
	const benchmark = JSON.parse(await readFile(join(options.benchmarkDir, "benchmark.json"), "utf8")) as BenchmarkSpec;
	if (benchmark.kind !== "development") throw new Error(`Benchmark ${benchmark.id} is not a development benchmark and cannot be run from A0.`);
	const facts = JSON.parse(await readFile(join(options.benchmarkDir, "board-facts.json"), "utf8")) as BoardFacts;
	const workspace = join(options.outDir, "workspace");
	if (existsSync(options.outDir) && readdirSync(options.outDir).length) throw new Error(`Run folder ${options.outDir} is not empty.`);
	await mkdir(workspace, { recursive: true });
	const allowed: AllowedInput[] = [];
	for (const input of benchmark.allowedInputs) {
		const dest = resolveInWorkspace(workspace, input.to);
		if (!dest.ok) throw new Error(dest.text);
		await mkdir(dirname(dest.abs), { recursive: true });
		await copyFile(join(options.benchmarkDir, input.from), dest.abs);
		allowed.push({ to: input.to, sha256: sha256(await readFile(join(options.benchmarkDir, input.from))) });
	}
	const checked = await validateCleanStart(workspace, allowed);
	const manifest = buildManifest({ benchmark, inventory: checked.inventory, tools: options.tools ?? discoverTools(), gaps: blockingGaps(benchmark, facts), model: options.model, now: options.now });
	const manifestPath = join(options.outDir, "manifest.json");
	await writeFile(manifestPath, JSON.stringify(manifest, null, "\t") + "\n");
	const command = `npx tsx examples/autonomous/scripts/create_run.ts --benchmark ${benchmark.id} --out ${options.outDir}`;
	return { runDir: options.outDir, workspace, manifestPath, manifest, valid: checked.valid && manifest.blockingGaps.length === 0, violations: checked.violations, command };
}
