import { readFile } from "node:fs/promises";
import path from "node:path";
import { loadProjectConfig } from "./project.ts";
import { collectProjectFacts, summarizeProjectFacts, type ProjectFacts } from "./fpga/project-facts.ts";
import { buildRepoMap, type RepoMapResult } from "./repo-map.ts";
import { mergeVivadoFacts, runVivadoStage, type StageOptions } from "./fpga/project-facts-vivado.ts";
import type { VivadoFacts } from "./fpga/project-facts.ts";

const inspectionCache = new Map<string, { revision: string; result: Promise<VivadoFacts> }>();

const MAX_CONTEXT_CHARS = 5000;
const IMPORTANT_FILES = [
	"AGENTS.md", "CLAUDE.md", "README.md", "README", "CONTRIBUTING.md",
	"package.json", "pyproject.toml", "requirements.txt", "Cargo.toml", "go.mod",
	"CMakeLists.txt", "Makefile", "project.json",
];

interface PackageManifest {
	name?: unknown;
	scripts?: unknown;
}

export interface ProjectContext {
	text: string;
	languages: string[];
	buildSystems: string[];
	importantFiles: string[];
	checks: string[];
	repoMap: RepoMapResult;
	/** REL2-X offline project facts; present only for a Vivado project or an HDL folder. */
	facts?: ProjectFacts;
}

function unique(values: string[]): string[] {
	return [...new Set(values.filter(Boolean))];
}

function languageFor(file: string): string | undefined {
	const ext = path.extname(file).toLowerCase();
	if ([".ts", ".tsx"].includes(ext)) return "TypeScript";
	if ([".js", ".jsx", ".mjs", ".cjs"].includes(ext)) return "JavaScript";
	if (ext === ".py") return "Python";
	if ([".v", ".sv", ".vh", ".svh"].includes(ext)) return "Verilog/SystemVerilog";
	if ([".vhd", ".vhdl"].includes(ext)) return "VHDL";
	if ([".c", ".h"].includes(ext)) return "C";
	if ([".cc", ".cpp", ".cxx", ".hh", ".hpp"].includes(ext)) return "C++";
	if (ext === ".rs") return "Rust";
	if (ext === ".go") return "Go";
	if (ext === ".java") return "Java";
	if (ext === ".tcl") return "Tcl";
	if ([".sh", ".bash"].includes(ext)) return "Shell";
	return undefined;
}

async function readPackageJson(folder: string): Promise<PackageManifest | null> {
	try {
		const parsed = JSON.parse(await readFile(path.join(folder, "package.json"), "utf8"));
		return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as PackageManifest : null;
	} catch {
		return null;
	}
}

function packageChecks(manifest: PackageManifest | null): string[] {
	if (!manifest?.scripts || typeof manifest.scripts !== "object" || Array.isArray(manifest.scripts)) return [];
	const scripts = manifest.scripts as Record<string, unknown>;
	const preferred = ["test", "typecheck", "lint", "check", "build"];
	return preferred.filter((name) => typeof scripts[name] === "string").map((name) => `npm run ${name}`);
}

/** Build a bounded, deterministic repository profile for a coding session. */
export async function buildProjectContext(folder: string, options: { cacheDir?: string; inspection?: StageOptions } = {}): Promise<ProjectContext> {
	const repoMap = await buildRepoMap(folder);
	const paths = new Set(repoMap.entries.map((entry) => entry.path.replace(/\\/g, "/")));
	const importantFiles = IMPORTANT_FILES.filter((name) => paths.has(name));
	const languages = unique(repoMap.entries.map((entry) => languageFor(entry.path)).filter((value): value is string => Boolean(value)));
	const buildSystems: string[] = [];
	if (paths.has("package.json")) buildSystems.push("Node/npm");
	if (paths.has("pyproject.toml") || paths.has("requirements.txt") || paths.has("setup.py")) buildSystems.push("Python");
	if (paths.has("Cargo.toml")) buildSystems.push("Cargo");
	if (paths.has("go.mod")) buildSystems.push("Go modules");
	if (paths.has("CMakeLists.txt")) buildSystems.push("CMake");
	if (paths.has("Makefile") || paths.has("makefile")) buildSystems.push("Make");
	if (repoMap.entries.some((entry) => /(^|\/)[^/]+\.xpr$/i.test(entry.path))) buildSystems.push("Vivado");

	const project = await loadProjectConfig(folder);
	const configuredChecks = project.error ? [] : project.config.commands.map((command) => `${command.name}: ${command.run}`);
	const packageManifest = await readPackageJson(folder);
	const checks = unique([...configuredChecks, ...packageChecks(packageManifest)]);
	const packageName = typeof packageManifest?.name === "string" ? packageManifest.name : undefined;

	let facts: ProjectFacts | undefined;
	if (repoMap.entries.some((entry) => /\.(xpr|v|sv|vhd|vhdl)$/i.test(entry.path))) {
		try {
			const collected = await collectProjectFacts(folder, options);
			if (collected.kind !== "empty") facts = collected;
			if (facts?.xpr && options.inspection) {
				const xpr = path.resolve(folder, facts.xpr);
				const revision = `${facts.hash}\0${options.inspection.vivado ?? "auto"}`;
				let cached = inspectionCache.get(xpr);
				if (cached?.revision !== revision) {
					cached = { revision, result: runVivadoStage(xpr, options.inspection).catch(error => ({ ran: false, error: `vivado stage failed: ${String(error)}` })) };
					inspectionCache.set(xpr, cached);
				}
				const inspected = await cached.result;
				// Share pending work and successful facts, but let the next request
				// recover from a timeout, unavailable tool or transient launch failure.
				if (!inspected.ran && inspectionCache.get(xpr) === cached) inspectionCache.delete(xpr);
				facts = mergeVivadoFacts(facts, inspected);
			}
		} catch {
			facts = undefined;
		}
	}

	const lines = [
		"## Project profile (detected automatically)",
		packageName ? `Project: ${packageName}` : "",
		languages.length ? `Languages: ${languages.join(", ")}` : "Languages: not detected yet",
		buildSystems.length ? `Build systems: ${unique(buildSystems).join(", ")}` : "Build systems: not detected yet",
		importantFiles.length ? `Important files: ${importantFiles.join(", ")}` : "Important files: none detected",
		project.error ? `project.json problem: ${project.error}` : "",
		checks.length ? `Available checks:\n${checks.map((check) => `- ${check}`).join("\n")}` : "Available checks: none detected; inspect the repository before choosing a command.",
		facts ? summarizeProjectFacts(facts) : "",
		"Compact source map:",
		repoMap.text || "(empty folder)",
	].filter(Boolean);
	let text = lines.join("\n");
	if (text.length > MAX_CONTEXT_CHARS) text = `${text.slice(0, MAX_CONTEXT_CHARS - 35)}\n… project profile truncated`;
	return { text, languages, buildSystems: unique(buildSystems), importantFiles, checks, repoMap, facts };
}

export const CODING_WORKFLOW_GUIDANCE = `## Coding workflow
For a code change, first inspect the project profile and relevant instructions, then use repo_map with a focused query and read the files you need. Make the smallest coherent change. After editing, run the most relevant available check and fix failures when possible. Never say a change is verified unless a check actually succeeded; if no check was run, say so plainly.`;
