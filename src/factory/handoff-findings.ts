import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { HandoffFindings } from "../shared/handoff.ts";

/**
 * REL3-J: findings from an FPGA Agent session are used only when every file they were based on is unchanged in the
 * project now. Missing revision evidence, a changed or missing file, or a path outside the project withholds them.
 */
export async function checkHandoffFindings(workspace: string, findings: HandoffFindings): Promise<{ title: string; text: string } | { title: string; rejected: string }> {
	const { title } = findings;
	const files = Object.entries(findings.observed);
	// REL3-A6/J3: coverage comes from the record's own count, never from the entries that survived.
	if (findings.malformed) return { title, rejected: "the handoff's file record is malformed or has conflicting entries" };
	if (findings.expected === undefined || findings.expected === 0) return { title, rejected: "the handoff records no file revisions from the Agent's reads, so it cannot be checked against the current files" };
	if (files.length !== findings.expected) return { title, rejected: `the handoff records ${files.length} of ${findings.expected} file revisions, so its findings are not fully backed` };
	const root = path.resolve(workspace);
	for (const [file, hash] of files) {
		const full = path.resolve(root, file);
		if (path.isAbsolute(file) || file.split(/[\\/]/).includes("..") || !full.startsWith(root + path.sep)) return { title, rejected: `${file} is not a project file` };
		const now = await readFile(full).catch(() => undefined);
		if (!now) return { title, rejected: `${file} no longer exists` };
		if (createHash("sha256").update(now).digest("hex") !== hash) return { title, rejected: `${file} changed since the investigation` };
	}
	return { title, text: findings.text };
}
