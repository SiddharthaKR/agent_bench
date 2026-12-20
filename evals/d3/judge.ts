// Sealed judge: only the case's editable files come from the candidate; everything else (submodules, the judge bench) is the pristine case copy.
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { caseDir, firstCompileError, listCases, parseVerdict, simulate } from "./cases.ts";

export interface JudgeResult { verdict: "pass" | "fail" | "infra"; firstFailure?: string; detail?: string; ms: number }

const svFiles = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir).filter((name) => /\.s?vh?$/.test(name)).sort().map((name) => path.join(dir, name)) : []);

export async function judge(caseId: string, candidateWorkspace: string): Promise<JudgeResult> {
	const start = Date.now();
	const info = listCases().find((entry) => entry.id === caseId);
	if (!info) throw new Error(`unknown D3 case ${caseId}`);
	const root = caseDir(caseId);
	const scratch = mkdtempSync(path.join(tmpdir(), `d3-judge-${caseId}-`));
	try {
		const rtl = path.join(scratch, "rtl");
		mkdirSync(rtl);
		for (const file of svFiles(path.join(root, "workspace", "rtl"))) copyFileSync(file, path.join(rtl, path.basename(file)));
		for (const rel of info.editable) {
			const from = path.join(candidateWorkspace, rel);
			if (!existsSync(from)) return { verdict: "fail", firstFailure: `editable file ${rel} is missing`, ms: Date.now() - start };
			mkdirSync(path.dirname(path.join(scratch, rel)), { recursive: true });
			copyFileSync(from, path.join(scratch, rel));
		}
		const bench = path.join(scratch, "judge_tb.sv");
		copyFileSync(path.join(root, "sealed", "judge_tb.sv"), bench);
		const sim = await simulate([...svFiles(rtl), bench], "judge_tb", scratch);
		const ms = Date.now() - start;
		if (sim.kind === "infra") return { verdict: "infra", detail: sim.output, ms };
		if (sim.kind === "compile-error") return { verdict: "fail", firstFailure: firstCompileError(sim.output), detail: "compile", ms };
		if (sim.kind === "timeout") return { verdict: "fail", firstFailure: "timeout", detail: sim.output.slice(-400), ms };
		const parsed = parseVerdict(sim.output);
		return parsed.pass ? { verdict: "pass", ms } : { verdict: "fail", firstFailure: parsed.firstFailure, ms };
	} finally {
		rmSync(scratch, { recursive: true, force: true });
	}
}
