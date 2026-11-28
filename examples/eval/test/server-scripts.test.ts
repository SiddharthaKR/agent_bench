import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { expect, it } from "vitest";

it("only announces a comparison after the report script succeeds", () => {
	const root = mkdtempSync(path.join(os.tmpdir(), "server-run-"));
	const scripts = path.join(root, "examples/eval/scripts");
	try {
		mkdirSync(scripts, { recursive: true });
		mkdirSync(path.join(root, "runs"));
		writeFileSync(path.join(root, "config.local.json"), "{}");
		copyFileSync("examples/eval/scripts/server_run.sh", path.join(scripts, "server_run.sh"));
		for (const runner of ["verilog_eval.sh", "verilog_eval_raw.sh"]) {
			writeFileSync(path.join(scripts, runner), "echo fixture-run\n");
		}
		writeFileSync(path.join(scripts, "verilog_eval_report.mjs"), 'console.log("fixture comparison"); process.exit(Number(process.env.REPORT_STATUS))');
		for (const status of [0, 1]) {
			const result = spawnSync("bash", ["examples/eval/scripts/server_run.sh"], {
				cwd: root, encoding: "utf8", env: { ...process.env, REPORT_STATUS: String(status) },
			});
			expect(result.stdout).toContain("fixture comparison");
			expect(result.stdout.includes("Saved to")).toBe(status === 0);
			expect(result.status).toBe(status);
		}
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

it("invokes the sibling report module to write the setup split", () => {
	const setup = readFileSync("examples/eval/scripts/server_setup.sh", "utf8");
	expect(setup).toMatch(/node "\$script_dir\/verilog_eval_report\.mjs" --write-split/);
});
