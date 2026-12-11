import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildVitisApp, buildVitisHlsNew } from "../src/starters/templates.ts";

// Each pattern below was a real mistake, found by running the command in Vivado or Vitis 2025.2.
const skill = (name: string) => readFile(path.resolve("agents/fpga/skills", `${name}.md`), "utf8");
const text = (files: { content: string }[]) => files.map((f) => f.content).join("\n");

describe("AMD tool commands taught to agents and written by starters", () => {
	it("skills use commands that exist in Vivado and Vitis 2025.2", async () => {
		const all = (await Promise.all(["vivado-batch", "block-design-address-map", "vitis-hls", "vitis-app"].map(skill))).join("\n");
		expect(all).not.toMatch(/`read_sv`/);
		expect(all).toContain("read_verilog -sv");
		expect(all).not.toMatch(/vitis-run[^`\n]*--csynth/);
		expect(all).toContain("v++ -c --mode hls");
		expect(all).not.toMatch(/get_xpfm_path\(\)`?,? /);
		expect(all).toMatch(/add_files -norecurse \[make_wrapper/);
	});

	it.each(["axis", "m_axi"])("the HLS starter (%s) uses 2025.2 commands and a testbench that compiles on its own", (interfaceMode) => {
		const files = buildVitisHlsNew({ part: "xczu48dr-ffvg1517-2-e", interfaceMode });
		const all = text(files);
		const tb = files.find((f) => f.path.startsWith("tb/"))!.content;
		expect(tb).toContain('#include "../src/kernel_top.h"');
		expect(tb).not.toMatch(/#include "[^"]*\.cpp"/);
		expect(all).not.toMatch(/--csynth/);
		const commands = Object.values(JSON.parse(files.find((f) => f.path === "project.json")!.content).commands as Record<string, { run: string }>).map((c) => c.run);
		expect(commands.filter((c) => /^vitis_hls\b/.test(c) && !c.endsWith("scripts/hls.tcl"))).toEqual([]);
		if (interfaceMode === "axis") expect(all).toContain("hls::stream<int32_t>");
		else expect(tb).toMatch(/DEPTH = 64/);
	});

	it("the Vitis app starter uses the real domain name and xpfm path, and a clean that works on Windows", () => {
		const files = buildVitisApp({});
		const py = files.find((f) => f.path.endsWith(".py"))!.content;
		expect(py).toContain('domain="standalone_psu_cortexa53_0"');
		expect(py).toContain("vitis_ws/platform/export/platform/platform.xpfm");
		expect(py).not.toMatch(/get_xpfm_path|standalone_domain/);
		expect(files.find((f) => f.path === "project.json")!.content).not.toMatch(/rm -rf/);
	});
});
