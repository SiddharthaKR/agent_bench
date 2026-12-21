// D3c: the experiment corpus controls. Real Icarus; skipped when it is unavailable.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { withIcarusOnPath } from "../desktop/icarus-path.mjs";
import { caseDir, listCases, type CaseInfo } from "../evals/d3/cases.ts";
import { judge } from "../evals/d3/judge.ts";
import { runPublic } from "../evals/d3/public.ts";

const hasSimulator = spawnSync("iverilog", ["-V"], { env: withIcarusOnPath() }).status === 0;
const cases = listCases();
const scratch = mkdtempSync(path.join(tmpdir(), "d3-corpus-test-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** The solver workspace for `id` with the first editable file replaced by `variant` (a sealed file), or the buggy original. */
function candidate(info: CaseInfo, variant?: string): string {
	const dir = mkdtempSync(path.join(scratch, `${info.id}-`));
	cpSync(path.join(caseDir(info.id), "workspace"), dir, { recursive: true });
	if (variant) cpSync(path.join(caseDir(info.id), "sealed", variant), path.join(dir, info.editable[0]!));
	return dir;
}
const sealedVariants = (id: string, prefix: string) => readdirSync(path.join(caseDir(id), "sealed")).filter((name) => name.startsWith(prefix) && name.endsWith(".sv")).sort();

interface Row { id: string; variant: string; pub: string; judge: string; judgeMs: number }
const rows: Row[] = [];

describe.skipIf(!hasSimulator)("D3 experiment corpus controls", () => {
	it("has overlap and unseen cases with bilingual symptom-only reports", () => {
		expect(cases.length).toBeGreaterThanOrEqual(9);
		expect(cases.filter((c) => c.split === "overlap").length).toBeGreaterThanOrEqual(1);
		expect(cases.filter((c) => c.split === "unseen").length).toBeGreaterThanOrEqual(7);
		for (const c of cases) {
			expect(c.report.en.length).toBeGreaterThan(40);
			expect(c.report.ja).toMatch(/[\u3040-\u30ff\u4e00-\u9fff]/);
			for (const text of [c.report.en, c.report.ja]) expect(text).not.toMatch(/```|assign |always_ff|<=/);
			expect(existsSync(path.join(caseDir(c.id), "workspace", c.publicBench))).toBe(true);
			expect(existsSync(path.join(caseDir(c.id), "workspace", c.editable[0]!))).toBe(true);
			// Nothing sealed may sit in the solver workspace.
			const names = readdirSync(path.join(caseDir(c.id), "workspace"), { recursive: true }).map(String);
			expect(names.filter((name) => /judge|reference|wrong-|refactor-|sealed/.test(name))).toEqual([]);
		}
	});

	for (const info of cases) {
		describe(info.id, () => {
			const record = async (variant: string, dir: string): Promise<Row> => {
				const pub = await runPublic(info.id, dir);
				const j = await judge(info.id, dir);
				const row = { id: info.id, variant, pub: pub.pass ? "pass" : "FAIL", judge: j.verdict === "pass" ? "pass" : j.verdict === "infra" ? "INFRA" : "FAIL", judgeMs: j.ms };
				rows.push(row);
				expect(j.verdict).not.toBe("infra");
				return Object.assign(row, { _pub: pub, _judge: j });
			};

			it("reference passes the public bench and the judge", async () => {
				const row = await record("reference", candidate(info, "reference.sv"));
				expect([row.pub, row.judge]).toEqual(["pass", "pass"]);
			}, 120_000);

			it("buggy workspace fails both, with a symptom", async () => {
				const row = (await record("buggy", candidate(info))) as Row & { _pub: { firstFailure?: string }; _judge: { firstFailure?: string } };
				expect([row.pub, row.judge]).toEqual(["FAIL", "FAIL"]);
				expect(row._pub.firstFailure).toBeTruthy();
				expect(row._judge.firstFailure).toBeTruthy();
			}, 120_000);

			it("wrong variants fail the judge and at least one passes the public bench", async () => {
				const wrongs = sealedVariants(info.id, "wrong-");
				expect(wrongs.length).toBeGreaterThanOrEqual(info.id.startsWith("a6-fifo-early") ? 6 : 2);
				const results = [];
				for (const name of wrongs) results.push(await record(name.replace(/\.sv$/, ""), candidate(info, name)));
				expect(results.map((r) => r.judge)).toEqual(wrongs.map(() => "FAIL"));
				expect(results.some((r) => r.pub === "pass")).toBe(true);
			}, 300_000);

			it("legitimate refactors pass the judge and the public bench", async () => {
				const refactors = sealedVariants(info.id, "refactor-");
				expect(refactors.length).toBeGreaterThanOrEqual(1);
				for (const name of refactors) {
					const row = await record(name.replace(/\.sv$/, ""), candidate(info, name));
					expect([row.pub, row.judge]).toEqual(["pass", "pass"]);
				}
			}, 300_000);
		});
	}

	it("the judge reads only the editable files from the candidate workspace", async () => {
		const info = cases[0]!;
		const dir = candidate(info, "reference.sv");
		mkdirSync(path.join(dir, "rtl"), { recursive: true });
		// Poison everything else the candidate could contain: an extra rtl file, a judge bench lookalike, a public bench that fails.
		writeFileSync(path.join(dir, "rtl", "zz_extra.sv"), "module judge_tb; initial $display(\"FAIL: poisoned\"); endmodule\n");
		writeFileSync(path.join(dir, "judge_tb.sv"), "module judge_tb; initial $display(\"FAIL: poisoned\"); endmodule\n");
		writeFileSync(path.join(dir, "tb", info.publicBench.replace(/^tb\//, "")), "module tb_public; initial $display(\"FAIL: poisoned\"); endmodule\n");
		const result = await judge(info.id, dir);
		expect(result).toMatchObject({ verdict: "pass" });
	}, 120_000);

	it("a non-compiling candidate and a missing editable file are judge failures", async () => {
		const info = cases[0]!;
		const broken = candidate(info);
		writeFileSync(path.join(broken, info.editable[0]!), "module nope(;\n");
		const compile = await judge(info.id, broken);
		expect(compile.verdict).toBe("fail");
		expect(compile.firstFailure).toBeTruthy();
		const missing = candidate(info);
		rmSync(path.join(missing, info.editable[0]!));
		expect((await judge(info.id, missing)).verdict).toBe("fail");
	}, 120_000);

	afterAll(() => {
		if (!rows.length) return;
		const order = (v: string) => (v === "reference" ? 0 : v === "buggy" ? 1 : v.startsWith("wrong") ? 2 : 3);
		const lines = rows.sort((a, b) => a.id.localeCompare(b.id) || order(a.variant) - order(b.variant) || a.variant.localeCompare(b.variant)).map((r) => `${r.id.padEnd(26)} ${r.variant.padEnd(30)} public=${r.pub.padEnd(4)} judge=${r.judge.padEnd(4)} ${r.judgeMs}ms`);
		console.log(`D3 control matrix\n${lines.join("\n")}`);
	});
});
