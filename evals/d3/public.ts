// Public bench: the solver may read and run this; it is deliberately weaker than the sealed judge.
import { mkdtempSync, readdirSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { benchVerdict, listCases, simulate } from "./cases.ts";

/** `infra` is set only when the simulator itself was unavailable; it is never a candidate failure. */
export async function runPublic(caseId: string, workspace: string): Promise<{ pass: boolean; infra?: boolean; firstFailure?: string; output: string; ms: number }> {
	const start = Date.now();
	const info = listCases().find((entry) => entry.id === caseId);
	if (!info) throw new Error(`unknown D3 case ${caseId}`);
	const rtlDir = path.join(workspace, "rtl");
	const rtl = existsSync(rtlDir) ? readdirSync(rtlDir).filter((name) => /\.s?vh?$/.test(name)).sort().map((name) => path.join(rtlDir, name)) : [];
	const scratch = mkdtempSync(path.join(tmpdir(), `d3-public-${caseId}-`));
	try {
		const sim = await simulate([...rtl, path.join(workspace, info.publicBench)], info.publicTop, scratch);
		return { ...benchVerdict(sim), output: sim.output, ms: Date.now() - start };
	} finally {
		rmSync(scratch, { recursive: true, force: true });
	}
}
