import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { expect, it } from "vitest";

it("records the quality result for a generated design, including a checker failure", () => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "local-quality-"));
	const example = path.join(root, "examples/eval");
	try {
		fs.mkdirSync(path.join(example, "scripts"), { recursive: true });
		for (const script of ["eval_local.sh", "scoring.sh"]) {
			fs.copyFileSync("examples/eval/scripts/" + script, path.join(example, "scripts", script));
		}
		fs.cpSync("examples/eval/evals/gain", path.join(example, "evals/gain"), { recursive: true });
		fs.mkdirSync(path.join(root, "src/tools"), { recursive: true });
		fs.writeFileSync(path.join(root, "src/config.ts"), "export const loadConfig = () => ({ commands: {} });");
		fs.writeFileSync(path.join(root, "src/tools/quality.ts"), `
			import { readFileSync } from "node:fs";
			export function qualityReport(files, { spec }) {
				readFileSync(spec);
				if (process.env.CHECK_FAIL === "1") throw Error("fixture failure");
				return { pass: true, findings: [] };
			}`);
		fs.mkdirSync(path.join(example, "src"));
		for (const module of ["cli-result.ts", "results.ts"]) {
			fs.copyFileSync("examples/eval/src/" + module, path.join(example, "src", module));
		}
		fs.copyFileSync("config.json", path.join(root, "config.json"));
		const { design } = JSON.parse(fs.readFileSync(path.join(example, "evals/gain/eval.json"), "utf8"));
		// Ship a generated design with the fixture and stub the agent invocation.
		fs.mkdirSync(path.dirname(path.join(example, "evals/gain", design)), { recursive: true });
		fs.writeFileSync(path.join(example, "evals/gain", design), "module fixture; endmodule");
		fs.writeFileSync(path.join(root, "stubs.sh"), "npx() { return 0; }\n");
		for (const [fail, expected] of [["0", "pass"], ["1", "fail"]] as const) {
			const result = spawnSync("bash", ["examples/eval/scripts/eval_local.sh", "-m", "fixture"], {
				cwd: root, encoding: "utf8", env: { ...process.env, BASH_ENV: "./stubs.sh", CHECK_FAIL: fail },
			});
			expect(result.stdout, result.stderr).toContain("quality " + expected + ",");
			const rows = fs.readFileSync(path.join(root, "runs/results.jsonl"), "utf8").trim().split("\n");
			expect(JSON.parse(rows.at(-1)!).quality).toBe(expected);
		}
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});
