// Public bench: the solver may read and run this; it is deliberately weaker than the sealed judge.
import { mkdtempSync, readdirSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { firstCompileError, listCases, parseVerdict, simulate } from "./cases.ts";

export async function runPublic(caseId: string, workspace: string): Promise<{ pass: boolean; firstFailure?: string; output: string; ms: number }> {
	const start = Date.now();
	const info = listCases().find((entry) => entry.id === caseId);
	if (!info) throw new Error(`unknown D3 case ${caseId}`);
	const rtlDir = path.join(workspace, "rtl");
	const rtl = existsSync(rtlDir) ? readdirSync(rtlDir).filter((name) => /\.s?vh?$/.test(name)).sort().map((name) => path.join(rtlDir, name)) : [];
	const scratch = mkdtempSync(path.join(tmpdir(), `d3-public-${caseId}-`));
	try {
		const sim = await simulate([...rtl, path.join(workspace, info.publicBench)], info.publicTop, scratch);
		const ms = Date.now() - start;
		if (sim.kind === "infra") return { pass: false, firstFailure: "simulator unavailable", output: sim.output, ms };
		if (sim.kind === "compile-error") return { pass: false, firstFailure: firstCompileError(sim.output), output: sim.output, ms };
		if (sim.kind === "timeout") return { pass: false, firstFailure: "timeout", output: sim.output, ms };
		const parsed = parseVerdict(sim.output);
		return { pass: parsed.pass, firstFailure: parsed.firstFailure, output: sim.output, ms };
	} finally {
		rmSync(scratch, { recursive: true, force: true });
	}
}
