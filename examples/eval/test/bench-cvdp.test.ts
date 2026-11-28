import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const EVAL_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REPO_ROOT = path.resolve(EVAL_ROOT, "../..");

function findPython(): string | undefined {
	const candidates = [
		"python3",
		"python",
		...(process.platform === "win32" && process.env.LOCALAPPDATA
			? [path.join(process.env.LOCALAPPDATA, "Python", "bin", "python.exe")]
			: []),
	];
	for (const cmd of candidates) {
		const res = spawnSync(cmd, ["--version"], { encoding: "utf8", windowsHide: true });
		if (res.status === 0 && /^Python\s+3\./i.test((res.stdout || "") + (res.stderr || ""))) return cmd;
	}
	return undefined;
}

describe("CVDP custom model factory (python -I unittest)", () => {
	const py = findPython();

	it.skipIf(!py)("builds OpenAI-compatible requests from config env and refuses solution markers", () => {
		const factoryPath = path.join(EVAL_ROOT, "scripts", "bench", "cvdp_factory.py");
		expect(fs.existsSync(factoryPath)).toBe(true);
		const res = spawnSync(py!, ["-I", "-m", "unittest", "discover", "-s", path.join(EVAL_ROOT, "scripts", "bench"), "-p", "test_cvdp_factory.py"], {
			encoding: "utf8",
			windowsHide: true,
			env: { ...process.env, PYTHONPATH: path.join(EVAL_ROOT, "scripts", "bench") },
		});
		expect(res.status, res.stdout + res.stderr).toBe(0);
	});
});

describe("CVDP shell runner and server helper", () => {
	it("parses server config and flags commercial datasets in cvdp.sh", async () => {
		const mod = await import("../scripts/bench/server_env.mjs");
		const env = mod.serverEnvFromConfig(REPO_ROOT, "mac-gptoss");
		expect(env.CVDP_SERVER_NAME).toBe("mac-gptoss");
		expect(env.CVDP_SERVER_MODEL).toBeTruthy();
		expect(env.CVDP_SERVER_BASE_URL).toContain("/v1");
		// The values come straight from config.json, whatever the owner sets there.
		const entry = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "config.json"), "utf8")).servers["mac-gptoss"];
		expect(env.CVDP_SERVER_MAX_TOKENS).toBe(String(entry.maxTokens));
		expect(env.CVDP_SERVER_TIMEOUT).toBe(String(entry.seconds));

		const cvdpSh = path.join(EVAL_ROOT, "scripts", "bench", "cvdp.sh");
		expect(fs.existsSync(cvdpSh)).toBe(true);
		const content = fs.readFileSync(cvdpSh, "utf8");
		expect(content).toContain("--server");
		expect(content).toContain("--dataset");
		expect(content).toContain("--id");
		expect(content).toContain("cvdp_factory.py");
		expect(content).toContain("_commercial");
	});

	it("cvdp.sh builds a separate raw or harness command per server, each with its own output folder", () => {
		const cvdpSh = path.join(EVAL_ROOT, "scripts", "bench", "cvdp.sh");
		const root = path.join(REPO_ROOT, "..", "Harness", "external", "cvdp");
		const local = path.join(REPO_ROOT, "external", "cvdp");
		const cvdpRoot = fs.existsSync(path.join(local, "run_benchmark.py")) ? local : root;
		if (!fs.existsSync(path.join(cvdpRoot, "run_benchmark.py"))) return; // CVDP not cloned on this machine
		const run = (...args: string[]) => spawnSync("bash", [cvdpSh, "--root", cvdpRoot, ...args], { encoding: "utf8", env: { ...process.env, CVDP_DRY_RUN: "1" } });
		const raw = run("--server", "mac-gptoss", "--mode", "raw");
		expect(raw.status).toBe(0);
		expect(raw.stdout).toMatch(/run_benchmark\.py .*-c .*cvdp_factory\.py/);
		expect(raw.stdout).toMatch(/-p \S*mac-gptoss-raw/);
		const harness = run("--server", "mac-qwen", "--mode", "harness");
		expect(harness.status).toBe(0);
		expect(harness.stdout).toMatch(/-g agent-bench-cvdp/);
		expect(harness.stdout).toMatch(/agentic_code_generation_no_commercial/);
		expect(harness.stdout).toMatch(/-p \S*mac-qwen-harness/);
		expect(run("--server", "mac-qwen", "--mode", "fast").status).toBe(2);
	});
});
