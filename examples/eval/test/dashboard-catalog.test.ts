import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { readEvalCatalog } from "../src/dashboard-catalog.ts";
import { discoverRtllmTasks } from "../src/bench/rtllm.ts";

const folders: string[] = [];
afterEach(async () => { for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true }); });
async function fixture() {
	const root = await mkdtemp(path.join(os.tmpdir(), "eval catalog "));
	folders.push(root);
	const evalRoot = path.join(root, "examples", "eval");
	await mkdir(evalRoot, { recursive: true });
	return { root, evalRoot };
}
const noProblems = () => { throw new Error("VerilogEval dataset is missing."); };

it("bounds discovery when the benchmark root points at an unrelated large directory", async () => {
	const { root } = await fixture();
	for (let i = 0; i < 6; i++) await mkdir(path.join(root, `folder-${i}`));
	expect(() => discoverRtllmTasks(root, 5)).toThrow(/limit|large/i);
});

it("lists all four suites with explicit setup issues when unavailable", async () => {
	const { root, evalRoot } = await fixture();
	const result = await readEvalCatalog(root, new URLSearchParams(), { evalRoot, probe: async () => false, verilogProblems: noProblems, bash: undefined });
	expect(result.suites.map(s => s.id)).toEqual(["performance", "verilog-eval", "rtllm", "cvdp", "project"]);
	for (const suite of result.suites.filter(item => item.id !== "performance")) { expect(suite.ready).toBe(false); expect(suite.issues.length).toBeGreaterThan(0); }
});

it("discovers RTLLM metadata in paths with spaces and excludes unsupported tasks", async () => {
	const { root, evalRoot } = await fixture();
	const rt = path.join(root, "benchmark with spaces");
	for (const name of ["good", "unsupported"]) {
		const dir = path.join(rt, "easy", name); await mkdir(dir, { recursive: true });
		await writeFile(path.join(dir, "design_description.txt"), "Synthetic catalog fixture");
		await writeFile(path.join(dir, "testbench.v"), "// Metadata discovery must not read this file.\n");
	}
	await mkdir(path.join(evalRoot, "scripts", "bench"), { recursive: true });
	await writeFile(path.join(evalRoot, "scripts", "bench", "rtllm-known-bad.json"), JSON.stringify({ unsupported: "fixture exclusion" }));
	const result = await readEvalCatalog(root, new URLSearchParams({ rtllmRoot: rt }), { evalRoot, probe: async () => true, verilogProblems: noProblems });
	const suite = result.suites.find(s => s.id === "rtllm")!;
	expect(suite.ready).toBe(true);
	expect(suite.tasks.map(t => t.id)).toEqual(["easy/good"]);
});

it("checks CVDP tools and the selected mode's dataset before enabling a run", async () => {
	const { root, evalRoot } = await fixture();
	const cvdp = path.join(root, "cvdp"); await mkdir(cvdp);
	await writeFile(path.join(cvdp, "run_benchmark.py"), "# Synthetic fixture\n");
	const dataset = path.join(root, "custom_no_commercial.jsonl"); await writeFile(dataset, "");
	const query = new URLSearchParams({ cvdpRoot: cvdp, cvdpDataset: dataset, cvdpMode: "harness" });
	const opts = { evalRoot, probe: async () => true, verilogProblems: noProblems, bash: "/fake/bash" };
	expect((await readEvalCatalog(root, query, opts)).suites.find(s => s.id === "cvdp")?.ready).toBe(true);
	const unavailable = await readEvalCatalog(root, query, { ...opts, probe: async (program: string) => program !== "docker" });
	expect(unavailable.suites.find(s => s.id === "cvdp")?.issues.join(" ")).toMatch(/Docker/i);
	query.delete("cvdpDataset");
	expect((await readEvalCatalog(root, query, opts)).suites.find(s => s.id === "cvdp")?.issues.join(" ")).toMatch(/dataset/i);
});

it("only offers repository tasks whose declared source files are available", async () => {
	const { root, evalRoot } = await fixture();
	const dir = path.join(evalRoot, "tasks", "pyrpl", "demo"); await mkdir(dir, { recursive: true });
	await writeFile(path.join(dir, "task.json"), JSON.stringify({ project: "pyrpl", files: ["rtl/top.v"], seconds: 10, check: { kind: "icarus", file: "tb.sv" } }));
	const source = path.join(root, "source"); await mkdir(source);
	const query = new URLSearchParams({ pyrplSource: source });
	const opts = { evalRoot, probe: async () => true, verilogProblems: noProblems };
	expect((await readEvalCatalog(root, query, opts)).suites.find(s => s.id === "project")?.ready).toBe(false);
	await mkdir(path.join(source, "rtl")); await writeFile(path.join(source, "rtl", "top.v"), "// synthetic source\n");
	const suite = (await readEvalCatalog(root, query, opts)).suites.find(s => s.id === "project")!;
	expect(suite.ready).toBe(true);
	expect(suite.tasks.map(t => t.id)).toEqual(["pyrpl/demo"]);
});

it("reports AMD Ross readiness and setup issues in the catalog", async () => {
	const { root, evalRoot } = await fixture();
	const opts = { evalRoot, probe: async () => true, verilogProblems: noProblems, bash: "/fake/bash" };
	const missing = await readEvalCatalog(root, new URLSearchParams(), opts);
	expect(missing.ross?.ready).toBe(false);
	expect(missing.ross?.issue).toMatch(/ross_vivado/);

	const skillsDir = path.join(root, "ross-skills");
	await mkdir(path.join(skillsDir, "vivado-rtl-lint"), { recursive: true });
	await writeFile(path.join(skillsDir, "vivado-rtl-lint", "SKILL.md"), "---\nname: vivado-rtl-lint\ndescription: lint\n---\nbody\n");
	const configLocalPath = path.join(root, "config.local.json");
	await writeFile(configLocalPath, JSON.stringify({
		mcpServers: [
			{ name: "ross_vivado", command: "node", args: ["bridge.mjs"] },
			{ name: "ross_docs", command: "", args: [], url: "http://127.0.0.1:8080/mcp/doc-search" },
		],
		ross: { skillsDir, skills: ["vivado-rtl-lint"] },
	}));
	const ready = await readEvalCatalog(root, new URLSearchParams(), { ...opts, configLocalPath });
	expect(ready.ross).toEqual({ ready: true });
});
