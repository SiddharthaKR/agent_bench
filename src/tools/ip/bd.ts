import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { ipReference } from "./catalog.ts";

const SKIP_DIRS = new Set(["node_modules", ".git", "runs", ".agentbench", "build", "out", "dist"]);

function commandStrings(entry: unknown): string[] {
	if (typeof entry === "string") return [entry];
	if (Array.isArray(entry)) return entry.filter((v): v is string => typeof v === "string");
	if (entry && typeof entry === "object" && "run" in entry) {
		return commandStrings((entry as { run?: unknown }).run);
	}
	return [];
}

async function readIfInWorkspace(workspace: string, relOrAbs: string): Promise<string | undefined> {
	const root = path.resolve(workspace);
	const abs = path.resolve(root, relOrAbs);
	const rel = path.relative(root, abs);
	if (rel.startsWith("..") || path.isAbsolute(rel)) return undefined;
	try {
		return await readFile(abs, "utf8");
	} catch {
		return undefined;
	}
}

async function findProjectTcl(workspace: string): Promise<string[]> {
	const texts: string[] = [];
	try {
		const raw = await readFile(path.join(workspace, "project.json"), "utf8");
		const parsed = JSON.parse(raw) as { commands?: Record<string, unknown> };
		const seen = new Set<string>();
		for (const entry of Object.values(parsed.commands ?? {})) {
			for (const text of commandStrings(entry)) {
				for (const match of text.matchAll(/([^\s"']+\.tcl)\b/gi)) {
					const tcl = match[1]!;
					if (seen.has(tcl)) continue;
					seen.add(tcl);
					const content = await readIfInWorkspace(workspace, tcl);
					if (content !== undefined) texts.push(content);
				}
			}
		}
	} catch {
		// Missing or unreadable project.json falls back to scanning *.tcl.
	}
	return texts;
}

async function scanBdTcl(dir: string, texts: string[]): Promise<void> {
	const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
	for (const entry of entries) {
		if (entry.isDirectory()) {
			if (!SKIP_DIRS.has(entry.name)) await scanBdTcl(path.join(dir, entry.name), texts);
			continue;
		}
		if (!entry.isFile() || !entry.name.toLowerCase().endsWith(".tcl")) continue;
		const content = await readFile(path.join(dir, entry.name), "utf8").catch(() => "");
		if (content.includes("create_bd_cell")) texts.push(content);
	}
}

export async function readBlockDesignTcl(workspace: string): Promise<string> {
	const fromProject = await findProjectTcl(workspace);
	if (fromProject.length > 0) return fromProject.join("\n");
	const scanned: string[] = [];
	await scanBdTcl(workspace, scanned);
	return scanned.join("\n");
}

export async function withIpReference(task: string, workspace: string, vivadoRoot?: string): Promise<string> {
	const bdTcl = await readBlockDesignTcl(workspace);
	const ref = ipReference(task, bdTcl, vivadoRoot);
	return ref ? `${task}\n\n## IP reference\n${ref}` : task;
}
