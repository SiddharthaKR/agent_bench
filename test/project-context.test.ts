import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildProjectContext } from "../src/project-context.ts";
import { clearRepoMapCache } from "../src/repo-map.ts";

const dirs: string[] = [];

afterEach(async () => {
	clearRepoMapCache();
	while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true });
});

describe("project context", () => {
	it("automatically inspects an XPR once per input revision when inspection is enabled", async () => {
		const root = await mkdtemp(path.join(os.tmpdir(), "context-inspect-")); dirs.push(root);
		await cp(path.resolve("test/fixtures/projects/xpr-real"), root, { recursive: true });
		let calls = 0;
		const options = { inspection: { vivado: "fixture", scratchDir: path.join(root, "runs/inspection"), exec: async () => { calls++; return { code: 0, timedOut: false, output: "AB_ORDER sources_1 top.v\nAB_DONE\n" }; } } };
		const a = await buildProjectContext(root, options);
		expect(a.facts?.vivado?.ran).toBe(true);
		expect(a.text).toContain("Vivado stage: ran");
		await buildProjectContext(root, options);
		expect(calls).toBe(1);
		await writeFile(path.join(root, "rtl/top.v"), "module top; endmodule\n");
		await buildProjectContext(root, options);
		expect(calls).toBe(2);
	});
	it("detects languages, manifests, project commands and package checks", async () => {
		const root = await mkdtemp(path.join(os.tmpdir(), "project-context-"));
		dirs.push(root);
		await mkdir(path.join(root, "src"));
		await writeFile(path.join(root, "README.md"), "# Demo\n");
		await writeFile(path.join(root, "src", "main.ts"), "export function main() {}\n");
		await writeFile(path.join(root, "rtl.sv"), "module rtl(input logic clk); endmodule\n");
		await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "demo", scripts: { test: "vitest run", build: "tsc" } }));
		await writeFile(path.join(root, "project.json"), JSON.stringify({ commands: { sim: "iverilog rtl.sv" }, agentTools: ["sim"] }));

		const profile = await buildProjectContext(root);
		expect(profile.languages).toEqual(expect.arrayContaining(["TypeScript", "Verilog/SystemVerilog"]));
		expect(profile.buildSystems).toContain("Node/npm");
		expect(profile.importantFiles).toEqual(expect.arrayContaining(["README.md", "package.json", "project.json"]));
		expect(profile.checks).toEqual(expect.arrayContaining(["sim: iverilog rtl.sv", "npm run test", "npm run build"]));
		expect(profile.text).toContain("Compact source map:");
		expect(profile.text).toContain("rtl.sv: rtl(clk)");
	});

	it("stays useful for an empty repository", async () => {
		const root = await mkdtemp(path.join(os.tmpdir(), "project-context-empty-"));
		dirs.push(root);
		const profile = await buildProjectContext(root);
		expect(profile.text).toContain("Languages: not detected yet");
		expect(profile.text).toContain("Available checks: none detected");
	});

	it("adds a short facts summary for a Vivado project and for an RTL folder, and none for plain software", async () => {
		const fixtures = path.resolve(import.meta.dirname, "fixtures", "projects");
		const xpr = await buildProjectContext(path.join(fixtures, "xpr-demo"));
		expect(xpr.text).toContain("## Project facts");
		expect(xpr.text).toContain("top: top (from demo.xpr)");
		expect(xpr.facts?.kind).toBe("xpr");
		const rtl = await buildProjectContext(path.join(fixtures, "rtl-only"));
		expect(rtl.text).toContain("top: top_rtl (inferred");
		const root = await mkdtemp(path.join(os.tmpdir(), "project-context-sw-"));
		dirs.push(root);
		await writeFile(path.join(root, "main.py"), "def main():\n    pass\n");
		const sw = await buildProjectContext(root);
		expect(sw.text).not.toContain("## Project facts");
		expect(sw.facts).toBeUndefined();
	});});
