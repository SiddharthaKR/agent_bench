import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const evalRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const script = path.join(evalRoot, "scripts", "bench", "cvdp.sh");
const bash = process.env.GIT_BASH_PATH || (process.platform === "win32" ? "C:/Program Files/Git/bin/bash.exe" : "/bin/bash");
const bashWorks = existsSync(bash) && spawnSync(bash, ["--version"], { encoding: "utf8", windowsHide: true }).status === 0;

describe("CVDP bounded dashboard run", () => {
	it.skipIf(!bashWorks)("runs against a one-row dataset subset and keeps output paths with spaces intact", () => {
		const temp = mkdtempSync(path.join(os.tmpdir(), "cvdp dashboard "));
		try {
			const root = path.join(temp, "cvdp checkout"); const example = path.join(root, "example_dataset"); const output = path.join(temp, "job artifacts");
			mkdirSync(example, { recursive: true }); writeFileSync(path.join(root, "run_benchmark.py"), "");
			const dataset = path.join(example, "sample_no_commercial.jsonl"); writeFileSync(dataset, '{"id":"one"}\n{"id":"two"}\n{"id":"three"}\n');
			const result = spawnSync(bash, [script, "--root", root, "--server", "mac-gptoss", "--dataset", dataset, "--output", output, "--limit", "1"], { encoding: "utf8", windowsHide: true, env: { ...process.env, CVDP_DRY_RUN: "1" } });
			expect(result.status, result.stderr).toBe(0);
			expect(readFileSync(path.join(output, "dashboard-dataset.jsonl"), "utf8").trim().split("\n")).toHaveLength(1);
			expect(result.stdout).toContain("dashboard-dataset.jsonl");
		} finally { rmSync(temp, { recursive: true, force: true }); }
	});
});
