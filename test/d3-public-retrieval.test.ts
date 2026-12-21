import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { withIcarusOnPath } from "../desktop/icarus-path.mjs";
import { caseDir, type CaseInfo } from "../evals/d3/cases.ts";
import { runPublic } from "../evals/d3/public.ts";
import { retrieveRtlReferences } from "../src/knowledge/rtl-refs.ts";

const fixtures = [
	{ id: "a6-fifo-count-race", expected: "p-nba-one-update" },
	{ id: "a6-fifo-early-full", expected: "p-width-wrap" },
] as const;
const hasIcarus = spawnSync("iverilog", ["-V"], { env: withIcarusOnPath() }).status === 0;

describe.skipIf(!hasIcarus)("D3 public FIFO retrieval controls", () => {
	for (const fixture of fixtures) {
		it(`${fixture.id}: public simulation and EN/JA retrieval use only public case inputs`, async () => {
			const root = caseDir(fixture.id);
			const info = JSON.parse(readFileSync(path.join(root, "case.json"), "utf8")) as CaseInfo;
			const workspace = path.join(root, "workspace");
			const rtl = info.editable.map((rel) => readFileSync(path.join(workspace, rel), "utf8")).join("\n");
			expect(rtl).not.toMatch(/\bmodule\s+cdc_fifo_gray\b/);

			const publicRun = await runPublic(fixture.id, workspace);
			expect(publicRun.infra).toBeUndefined();
			expect(publicRun.pass).toBe(false);
			expect(publicRun.output).toMatch(/^FAIL\b/m);

			for (const locale of ["en", "ja"] as const) {
				const refs = retrieveRtlReferences({
					text: `${info.report[locale]}\n${publicRun.firstFailure ?? ""}`,
					source: rtl,
				}, { limit: 3 });
				expect(refs[0]?.id, `${locale} expected principle ${fixture.expected}`).toBe(fixture.expected);
				expect(refs.map((ref) => ref.id)).not.toContain("cdc_fifo_gray");
			}
		});
	}
});
