import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { analyzeSpec, renderFindings, type Analysis } from "./board-facts.ts";
import { blockingGaps, type BenchmarkSpec, type BoardFacts, type CleanStartManifest } from "./clean-start.ts";
import { renderRequirementTable } from "./requirements.ts";

/** Analyse a development benchmark folder from its own files. */
export async function analyzeBenchmark(benchmarkDir: string): Promise<Analysis> {
	const benchmark = JSON.parse(await readFile(join(benchmarkDir, "benchmark.json"), "utf8")) as BenchmarkSpec;
	const facts = JSON.parse(await readFile(join(benchmarkDir, "board-facts.json"), "utf8")) as BoardFacts;
	const specMarkdown = await readFile(join(benchmarkDir, "SPEC.md"), "utf8");
	return analyzeSpec({ specMarkdown, facts, requiredGates: benchmark.requiredGates, blockingGaps: blockingGaps(benchmark, facts) });
}

/** Analyse the solver-visible inputs of a created run. Reads only the workspace spec and the manifest. */
export async function analyzeRun(runDir: string): Promise<Analysis> {
	const manifest = JSON.parse(await readFile(join(runDir, "manifest.json"), "utf8")) as CleanStartManifest;
	const facts = JSON.parse(await readFile(join(runDir, "workspace/spec/board-facts.json"), "utf8")) as BoardFacts;
	const specMarkdown = await readFile(join(runDir, "workspace/spec/SPEC.md"), "utf8");
	return analyzeSpec({ specMarkdown, facts, requiredGates: manifest.requiredGates, blockingGaps: manifest.blockingGaps });
}

/** Writes requirements.json next to the manifest. Also written when blocked, so the reason is on disk. */
export async function writeRequirements(outDir: string, a: Analysis): Promise<string> {
	const file = join(outDir, "requirements.json");
	await writeFile(file, JSON.stringify({
		schema: 1, status: a.status, requirementsHash: a.parsed?.requirementsHash ?? null,
		target: a.target ? { board: a.target.board, boardRevision: a.target.boardRevision, part: a.target.part } : null,
		requirements: a.parsed?.requirements ?? [], doc: a.parsed?.doc ?? null,
		findings: a.findings, schemaErrors: a.schemaErrors ?? [], message: a.message ?? null,
	}, null, "\t") + "\n");
	return file;
}

export function renderAnalysis(a: Analysis): string {
	const lines: string[] = [];
	if (a.parsed) lines.push(`Requirements ${a.parsed.requirementsHash.slice(0, 16)} (spec ${a.parsed.doc.spec} v${a.parsed.doc.version}, ${a.parsed.requirements.length} requirements)`, renderRequirementTable(a.parsed), "");
	if (a.message) lines.push(a.status === "needs_structuring" ? `NEEDS STRUCTURING: ${a.message}` : `INVALID REQUIREMENTS:\n${a.message}`);
	lines.push("Findings:", renderFindings(a.findings));
	lines.push(a.status === "ready" ? "READY: design generation may proceed." : `BLOCKED (${a.status}): design generation must not start.`);
	return lines.join("\n");
}
