import { execFile } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { childTracker, removeTestDir } from "./child-cleanup.ts";
import { parseProjectConfig } from "../src/project.ts";
import { createAppServer } from "../src/server/http.ts";
import type { Workflow } from "../src/shared/api.ts";
import type { Engine } from "../src/shared/engine.ts";
import { loadSkills } from "../src/skills.ts";
import {
	applyStarter,
	BOARD_PRESETS,
	detectStarter,
	listStarters,
	PART_PRESETS,
	type ApplyStarterResult,
	type StarterInfo,
} from "../src/starters/index.ts";
import { validateWorkflow } from "../src/workflow.ts";

const execFileAsync = promisify(execFile);
// Children of the isolation copy test, stopped before its folder is removed (see child-cleanup.ts).
const children = childTracker();
const tempDirs: string[] = [];
const servers: ReturnType<typeof createAppServer>[] = [];

async function makeTempDir(prefix: string): Promise<string> {
	const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

function fakeEngine(): Engine {
	return {
		config: async () => ({ agents: [], servers: [], defaultFolder: process.cwd() }),
		createSession: async () => { throw new Error("unused"); },
		listWorkflows: async () => [],
		saveWorkflow: async () => {},
		deleteWorkflow: async () => {},
		createWorkflowRun: async () => { throw new Error("unused"); },
	};
}

async function startServer(): Promise<string> {
	const server = createAppServer(fakeEngine());
	servers.push(server);
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const addr = server.address() as AddressInfo;
	return `http://127.0.0.1:${addr.port}`;
}

afterEach(async () => {
	while (servers.length > 0) {
		await new Promise<void>((resolve) => servers.pop()!.close(() => resolve()));
	}
	await children.stop();
	while (tempDirs.length > 0) {
		await removeTestDir(tempDirs.pop()!);
	}
});

describe("starters", () => {
	it("lists the starters and exposes board presets as a data list", () => {
		const ids = listStarters().map((s) => s.id);
		expect(ids).toEqual([
			"vivado-new",
			"vivado-existing",
			"vivado-bd-ref",
			"vitis-hls-new",
			"vitis-app",
			"git-hdl-repo",
			"factory-project",
			"factory-kcu116-press",
			"factory-kcu116-led",
			"factory-scu35-capture",
			"factory-stream-counter",
		]);
		expect(BOARD_PRESETS.some((b) => b.part === "xczu48dr-fsvg1517-2-e")).toBe(true);
		expect(PART_PRESETS.map((p) => p.value)).toEqual([
			...BOARD_PRESETS.map((b) => b.part),
			"custom",
		]);
	});

	it("previews and applies the same KCU116 fixture with a valid workflow and preserves existing files", async () => {
		const dir = await makeTempDir("starter-kcu116-");
		const starter = "factory-kcu116-press";
		const base = await startServer();
		const listed = await fetch(`${base}/api/starters?folder=${encodeURIComponent(dir)}`).then(response => response.json()) as { starters: StarterInfo[] };
		expect(listed.starters).toContainEqual(expect.objectContaining({ id: starter, label: "KCU116 press counter (Factory)" }));
		const apply = (dryRun: boolean) => fetch(`${base}/api/starters/apply`, {
			method: "POST", headers: { "content-type": "application/json" },
			body: JSON.stringify({ folder: dir, starter, dryRun }),
		});
		const preview = await apply(true);
		expect(preview.ok).toBe(true);
		expect((await preview.json() as ApplyStarterResult).files).toContainEqual({ path: "workflow.json", status: "create" });
		await expect(stat(path.join(dir, "workflow.json"))).rejects.toMatchObject({ code: "ENOENT" });

		await writeFile(path.join(dir, "TASK.md"), "Keep the local task\n");
		const applied = await apply(false);
		expect(applied.ok).toBe(true);
		const { files } = await applied.json() as ApplyStarterResult;
		expect(files).toContainEqual({ path: "TASK.md", status: "skipped" });
		expect(await readFile(path.join(dir, "TASK.md"), "utf8")).toBe("Keep the local task\n");
		const text = await readFile(path.join(dir, "workflow.json"), "utf8");
		expect(text).toBe(await readFile("examples/factory/kcu116-press-counter-dev/workflow.json", "utf8"));
		expect(validateWorkflow(JSON.parse(text) as Workflow)).toEqual([]);
		expect(await readFile(path.join(dir, "board/board.xdc"), "utf8")).toContain("create_clock -name board_clk -period 3.333");
		expect(files.every(file => !/judge|^runs\//.test(file.path))).toBe(true);
	});

	it.each([
		{ starter: "factory-kcu116-led", label: "KCU116 LED pattern (Factory)", mustHave: ["TASK.md", "workflow.json", "rtl/led_pattern.sv", "board/board.xdc", "spec/SPEC.md", "spec/board-facts.json", "checks/led_tb.sv", "checks/board_tb.sv"] },
		{ starter: "factory-scu35-capture", label: "SCU35 burst capture (Factory)", mustHave: ["TASK.md", "workflow.json", "rtl/stream_capture.sv", "scu35/scu35.xdc", "checks/capture_tb.sv", "checks/synthesis.mjs"] },
		{ starter: "factory-stream-counter", label: "Stream counter (Factory)", mustHave: ["TASK.md", "workflow.json", "rtl/stream_counter.sv", "factory/goal.json", "checks/contract_tb.sv", "checks/synthesis.mjs"] },
	])("$starter previews, applies a valid model-free workflow, leaks no judge or evaluator files and preserves existing files", async ({ starter, label, mustHave }) => {
		const dir = await makeTempDir("starter-example-");
		const base = await startServer();
		const listed = await fetch(`${base}/api/starters?folder=${encodeURIComponent(dir)}`).then(response => response.json()) as { starters: StarterInfo[] };
		expect(listed.starters).toContainEqual(expect.objectContaining({ id: starter, label, fields: [] }));
		const apply = (dryRun: boolean) => fetch(`${base}/api/starters/apply`, {
			method: "POST", headers: { "content-type": "application/json" },
			body: JSON.stringify({ folder: dir, starter, dryRun }),
		});
		const preview = await apply(true);
		expect(preview.ok).toBe(true);
		const planned = (await preview.json() as ApplyStarterResult).files;
		for (const file of mustHave) expect(planned).toContainEqual({ path: file, status: "create" });
		await expect(stat(path.join(dir, "workflow.json"))).rejects.toMatchObject({ code: "ENOENT" });

		await writeFile(path.join(dir, "TASK.md"), "Keep the local task\n");
		const applied = await apply(false);
		expect(applied.ok).toBe(true);
		const { files } = await applied.json() as ApplyStarterResult;
		expect(files).toContainEqual({ path: "TASK.md", status: "skipped" });
		expect(await readFile(path.join(dir, "TASK.md"), "utf8")).toBe("Keep the local task\n");
		const text = await readFile(path.join(dir, "workflow.json"), "utf8");
		const workflow = JSON.parse(text) as Workflow;
		expect(validateWorkflow(workflow)).toEqual([]);
		// The model comes from the UI picker, never from the workflow file.
		expect(text).not.toMatch(/"(?:model|server)"\s*:/);
		expect(files.every(file => !/judge|evaluator|reserved|eval-repro|^runs\/|^check\//i.test(file.path))).toBe(true);
		// The run shows how far a model got: simulation, then synthesis, then implementation.
		const ids = workflow.steps.map(step => step.id);
		expect(ids.indexOf("synthesis")).toBeGreaterThan(-1);
		expect(ids.indexOf("synthesis")).toBeLessThan(ids.indexOf("implementation"));
		expect(ids.indexOf("implementation")).toBeGreaterThan(-1);
	});

	it("the LED starter emits only public material: no evaluator files and no hidden control or variant sources", async () => {
		const dir = await makeTempDir("starter-led-public-");
		const { files } = await applyStarter(dir, "factory-kcu116-led");
		expect(files.every(file => file.status === "written")).toBe(true);
		expect(files.some(file => /evaluator|variants|control|reference-checker|reserved-a7/.test(file.path))).toBe(false);
		// Starter pack, not a solution: RTL files are port skeletons with no behavior.
		for (const rtl of ["rtl/led_pattern.sv", "board/top.sv"]) {
			const code = (await readFile(path.join(dir, rtl), "utf8")).replace(/\/\/.*$/gm, "");
			expect(code).toMatch(/^\s*module\s/m);
			expect(code).not.toMatch(/\b(?:assign|always|initial|reg|IBUFDS)\b|<=/);
		}
		const workflow = JSON.parse(await readFile(path.join(dir, "workflow.json"), "utf8")) as Workflow;
		const ids = workflow.steps.map(step => step.id);
		expect(ids.indexOf("simulation")).toBeLessThan(ids.indexOf("synthesis"));
		expect(ids.indexOf("synthesis")).toBeLessThan(ids.indexOf("implementation"));
		const spec = await readFile(path.join(dir, "spec/SPEC.md"), "utf8");
		expect(spec).toBe(await readFile("examples/autonomous/led-pattern/SPEC.md", "utf8"));
		// Pins come only from the facts file: every XDC pin and I/O standard is a facts value.
		const facts = JSON.parse(await readFile(path.join(dir, "spec/board-facts.json"), "utf8")) as { facts: { value: string }[] };
		const values = new Set(facts.facts.map(fact => fact.value));
		const xdc = await readFile(path.join(dir, "board/board.xdc"), "utf8");
		for (const [, pin] of xdc.matchAll(/PACKAGE_PIN (\w+)/g)) expect(values.has(pin!)).toBe(true);
		for (const [, standard] of xdc.matchAll(/IOSTANDARD (\w+)/g)) expect(values.has(standard!)).toBe(true);
	});

	it("the SCU35 capture starter ships only a port skeleton for the module to write", async () => {
		const dir = await makeTempDir("starter-scu35-skeleton-");
		await applyStarter(dir, "factory-scu35-capture");
		for (const [file, name] of [["rtl/stream_capture.sv", "stream_capture"], ["rtl/stream_counter.sv", "stream_counter"], ["scu35/top.sv", "scu35_counter"]] as const) {
			const code = (await readFile(path.join(dir, file), "utf8")).replace(/\/\/.*$/gm, "").replace(/^\s*(?:input|output)\b.*$/gm, "");
			expect(code).toMatch(new RegExp(`^\\s*module\\s+${name}`, "m"));
			expect(code, file).not.toMatch(/\b(?:assign|always|initial|reg|IBUFDS)\b|<=|^\s*\w+\s+\w+\s*\(\s*\./m);
		}
	});

	it("the stream counter starter ships the unmodified baseline, not the accepted-transfer solution", async () => {
		const dir = await makeTempDir("starter-counter-baseline-");
		await applyStarter(dir, "factory-stream-counter");
		const code = await readFile(path.join(dir, "rtl/stream_counter.sv"), "utf8");
		expect(code).toContain("else if (valid) count");
		expect(code).not.toMatch(/valid\s*&&\s*ready/);
	});

	it("checks KCU116 RTL tokens while ignoring verification words inside comments", async () => {
		const checker = pathToFileURL(path.resolve("examples/factory/kcu116-press-counter-dev/checks/portable-hdl.mjs")).href;
		await execFileAsync(process.execPath, ["--input-type=module", "-e", `
			import assert from "node:assert/strict";
			import { checkPortableHdl } from ${JSON.stringify(checker)};
			checkPortableHdl("module rtl; // count does not increment on release\\n/* force and $finish are comments */\\nendmodule");
			assert.throws(() => checkPortableHdl("module rtl; release sample; endmodule"), /standalone/);
			assert.throws(() => checkPortableHdl("module rtl; initial $finish; endmodule"), /Unsupported simulator task/);
		`]);
	});

	it("vivado-new dryRun lists files without writing, apply writes valid Verilog+TB and project.json, and never overwrites", async () => {
		const dir = await makeTempDir("starter-vivado-new-");
		const answers = { name: "blink", part: "xczu48dr-fsvg1517-2-e", top: "blink_top", language: "sv" };

		const dry = await applyStarter(dir, "vivado-new", answers, { dryRun: true });
		expect(dry.files.length).toBeGreaterThanOrEqual(7);
		expect(dry.files.every((f) => f.status === "create")).toBe(true);
		await expect(stat(path.join(dir, "project.json"))).rejects.toThrow();

		// Pre-create AGENTS.md to verify existing files are never overwritten.
		await writeFile(path.join(dir, "AGENTS.md"), "# Keep me\n", "utf8");

		const applied = await applyStarter(dir, "vivado-new", answers, { dryRun: false });
		const agentsEntry = applied.files.find((f) => f.path === "AGENTS.md");
		expect(agentsEntry?.status).toBe("skipped");
		expect(await readFile(path.join(dir, "AGENTS.md"), "utf8")).toBe("# Keep me\n");

		const projRaw = await readFile(path.join(dir, "project.json"), "utf8");
		const parsed = parseProjectConfig(projRaw);
		expect(parsed.ok).toBe(true);
		if (parsed.ok) {
			expect(parsed.config.agentTools).toEqual(["sim", "sim_icarus"]);
			expect(parsed.config.commands.map((c) => c.name)).toEqual(
				expect.arrayContaining(["sim", "sim_icarus", "synth", "impl", "timing", "bitstream"]),
			);
		}

		// Compile and run generated SV + TB with Icarus Verilog.
		const outVvp = path.join(dir, "sim.vvp");
		await execFileAsync("iverilog", [
			"-g2012",
			"-o",
			outVvp,
			path.join(dir, "src/blink_top.sv"),
			path.join(dir, "tb/tb_blink_top.sv"),
		]);
		const { stdout } = await execFileAsync("vvp", [outVvp], { cwd: dir });
		expect(stdout).toContain("PASS");
		await expect(stat(path.join(dir, "tb_blink_top.vcd"))).resolves.toBeTruthy();
	});

	it("factory-project dryRun plans the files, apply fills the chosen part, leaves <PART> otherwise, and never overwrites", async () => {
		const blank = await makeTempDir("starter-factory-blank-");
		const dry = await applyStarter(blank, "factory-project", {}, { dryRun: true });
		expect(dry.files.map((f) => f.path)).toContain("workflow.json");
		expect(dry.files.every((f) => f.status === "create")).toBe(true);
		await expect(stat(path.join(blank, "workflow.json"))).rejects.toThrow();
		await applyStarter(blank, "factory-project", {});
		const blankTcl = await readFile(path.join(blank, "checks/build.tcl"), "utf8");
		expect(blankTcl).toContain("-part <PART>");

		const dir = await makeTempDir("starter-factory-part-");
		await writeFile(path.join(dir, "TASK.md"), "# Keep me\n", "utf8");
		const applied = await applyStarter(dir, "factory-project", { part: "custom", customPart: "xcku5p-ffvb676-2-e" });
		expect(applied.files.find((f) => f.path === "TASK.md")?.status).toBe("skipped");
		expect(await readFile(path.join(dir, "TASK.md"), "utf8")).toBe("# Keep me\n");
		const tcl = await readFile(path.join(dir, "checks/build.tcl"), "utf8");
		expect(tcl).toContain("-part xcku5p-ffvb676-2-e");
		expect(tcl).not.toContain("<PART>");
		expect(tcl).toContain("<TOP>");

		const preset = await makeTempDir("starter-factory-preset-");
		await applyStarter(preset, "factory-project", { part: BOARD_PRESETS[1]!.part });
		expect(await readFile(path.join(preset, "checks/build.tcl"), "utf8")).toContain(`-part ${BOARD_PRESETS[1]!.part}`);
	});

	it("vitis-hls-new writes valid HLS files and C++ testbench", async () => {
		const dir = await makeTempDir("starter-hls-");
		const answers = { name: "fir", top: "fir_filter", part: "xczu48dr-fsvg1517-2-e", clock: "10", interfaceMode: "axis" };
		const res = await applyStarter(dir, "vitis-hls-new", answers, { dryRun: false });
		expect(res.files.some((f) => f.path === "src/fir_filter.cpp" && f.status === "written")).toBe(true);
		expect(res.files.some((f) => f.path === "src/fir_filter.h" && f.status === "written")).toBe(true);
		expect(res.files.some((f) => f.path === "tb/tb_fir_filter.cpp" && f.status === "written")).toBe(true);
		expect(res.files.some((f) => f.path === "scripts/hls.tcl" && f.status === "written")).toBe(true);
		expect(res.files.some((f) => f.path === "hls_config.cfg" && f.status === "written")).toBe(true);

		const projRaw = await readFile(path.join(dir, "project.json"), "utf8");
		const parsed = parseProjectConfig(projRaw);
		expect(parsed.ok).toBe(true);
		if (parsed.ok) {
			expect(parsed.config.agentTools).toEqual(["csim"]);
		}

		// Compile HLS testbench with g++ -fsyntax-only when g++ and the Vitis HLS headers are available.
		const includes = ["-I", path.join(dir, "src"), ...(process.env.XILINX_HLS ? ["-I", path.join(process.env.XILINX_HLS, "include")] : [])];
		const probe = path.join(dir, "hls-probe.cpp");
		await writeFile(probe, "#include <hls_stream.h>\n");
		let hlsReady = true;
		try {
			await execFileAsync("g++", ["-fsyntax-only", ...includes, probe]);
		} catch {
			hlsReady = false;
		}
		await rm(probe, { force: true });
		if (hlsReady) {
			await execFileAsync("g++", ["-fsyntax-only", ...includes, path.join(dir, "tb/tb_fir_filter.cpp")]);
		} else {
			console.info("Skipping g++ -fsyntax-only check: g++ or Vitis HLS headers (hls_stream.h) are not available.");
		}
	});

	it("vitis-app writes platform/app scripts, main.c, and valid project.json", async () => {
		const dir = await makeTempDir("starter-vitis-app-");
		const res = await applyStarter(dir, "vitis-app", {
			xsa: "hw/base.xsa",
			processor: "psu_cortexa53_0",
			os: "standalone",
		}, { dryRun: false });
		expect(res.files.some((f) => f.path === "scripts/create_platform_app.py" && f.status === "written")).toBe(true);
		expect(res.files.some((f) => f.path === "src/main.c" && f.status === "written")).toBe(true);
		const parsed = parseProjectConfig(await readFile(path.join(dir, "project.json"), "utf8"));
		expect(parsed.ok).toBe(true);
		if (parsed.ok) {
			expect(parsed.config.commands.map((c) => c.name)).toEqual(expect.arrayContaining(["platform", "build", "clean"]));
		}
	});

	it("detects .xpr -> vivado-existing and parses part, top, and BD names", async () => {
		const dir = await makeTempDir("detect-xpr-");
		await writeFile(path.join(dir, "myproj.xpr"), [
			`<?xml version="1.0" encoding="UTF-8"?>`,
			`<Project Version="7" Minor="65">`,
			`  <Option Name="Part" Val="xc7z020clg400-1"/>`,
			`  <FileSet Name="sources_1" Type="DesignSrcs">`,
			`    <File Path="$PSRCDIR/sources_1/bd/design_1/design_1.bd"/>`,
			`    <Config><Option Name="TopModule" Val="design_1_wrapper"/></Config>`,
			`  </FileSet>`,
			`</Project>`,
		].join("\n"), "utf8");

		const detected = await detectStarter(dir);
		expect(detected.suggested).toBe("vivado-existing");
		expect(detected.detected.part).toBe("xc7z020clg400-1");
		expect(detected.detected.top).toBe("design_1_wrapper");
		expect(detected.detected.bds).toEqual(["design_1"]);

		await applyStarter(dir, "vivado-existing", {}, { dryRun: false });
		const agentsMd = await readFile(path.join(dir, "AGENTS.md"), "utf8");
		expect(agentsMd).toContain("xc7z020clg400-1");
		expect(agentsMd).toContain("design_1_wrapper");
		expect(agentsMd).toContain("design_1");
		expect(parseProjectConfig(await readFile(path.join(dir, "project.json"), "utf8")).ok).toBe(true);
	});

	it("detects any block-design Tcl -> vivado-bd-ref with build/timing scripts, IPs, and free address range", async () => {
		const dir = await makeTempDir("detect-bd-ref-");
		await writeFile(path.join(dir, "system_bd.tcl"), [
			`create_project sys sys -part xc7z020clg400-1`,
			`create_bd_design "sys_bd"`,
			`create_bd_cell -type ip -vlnv xilinx.com:ip:processing_system7:5.5 ps7_0`,
			`create_bd_cell -type ip -vlnv xilinx.com:ip:axi_gpio:2.0 gpio_0`,
			`assign_bd_address -offset 0x40000000 -range 0x00010000 -target_address_space [get_bd_addr_spaces ps7_0/Data] [get_bd_addr_segs gpio_0/S_AXI/Reg] -force`,
			`assign_bd_address -offset 0x40010000 -range 0x00010000 -target_address_space [get_bd_addr_spaces ps7_0/Data] [get_bd_addr_segs timer_0/S_AXI/Reg] -force`,
		].join("\n"), "utf8");
		await writeFile(path.join(dir, "build_bit.tcl"), "exit\n", "utf8");
		await writeFile(path.join(dir, "check_timing.tcl"), "exit\n", "utf8");
		await writeFile(path.join(dir, "Makefile"), "all:\n\techo ok\n", "utf8");

		const detected = await detectStarter(dir);
		expect(detected.suggested).toBe("vivado-bd-ref");
		expect(detected.detected.bdTclFile).toBe("system_bd.tcl");
		expect(detected.detected.buildScript).toBe("build_bit.tcl");
		expect(detected.detected.timingScript).toBe("check_timing.tcl");
		expect(detected.detected.makefile).toBe("Makefile");
		expect(detected.detected.ips).toEqual(expect.arrayContaining(["processing_system7", "axi_gpio"]));
		expect(detected.detected.freeAddressRange).toBe("0x40020000 (64K)");

		await applyStarter(dir, "vivado-bd-ref", {}, { dryRun: false });
		const projRaw = await readFile(path.join(dir, "project.json"), "utf8");
		expect(parseProjectConfig(projRaw).ok).toBe(true);
		expect(projRaw).toContain("system_bd.tcl");
		expect(projRaw).toContain("build_bit.tcl");
		expect(projRaw).toContain("check_timing.tcl");
		const agentsMd = await readFile(path.join(dir, "AGENTS.md"), "utf8");
		expect(agentsMd).toContain("0x40020000 (64K)");
	});

	it("detects HDL folders and build script -> git-hdl-repo", async () => {
		const dir = await makeTempDir("detect-git-hdl-");
		await mkdir(path.join(dir, "rtl"), { recursive: true });
		await mkdir(path.join(dir, "tb"), { recursive: true });
		await writeFile(path.join(dir, "rtl/alu.v"), "module alu; endmodule\n", "utf8");
		await writeFile(path.join(dir, "tb/tb_alu.v"), "module tb_alu; endmodule\n", "utf8");
		await writeFile(path.join(dir, "Makefile"), "all:\n\techo build\n", "utf8");

		const detected = await detectStarter(dir);
		expect(detected.suggested).toBe("git-hdl-repo");
		expect(detected.detected.hdlDirs).toEqual(["rtl"]);
		expect(detected.detected.tbDirs).toEqual(["tb"]);
		expect(detected.detected.hdlModules).toEqual(["alu"]);
		expect(detected.detected.buildScript).toBe("Makefile");

		await applyStarter(dir, "git-hdl-repo", { module: "alu" }, { dryRun: false });
		const projRaw = await readFile(path.join(dir, "project.json"), "utf8");
		const parsed = parseProjectConfig(projRaw);
		expect(parsed.ok).toBe(true);
		if (parsed.ok) {
			expect(parsed.config.agentTools).toEqual(["sim", "lint"]);
			expect(parsed.config.commands.map((c) => c.name)).toEqual(expect.arrayContaining(["sim", "lint", "build"]));
		}
	});

	it("detects #pragma HLS -> vitis-hls-new", async () => {
		const dir = await makeTempDir("detect-hls-");
		await writeFile(path.join(dir, "kernel.cpp"), "void top(int a) {\n#pragma HLS INTERFACE s_axilite port=return\n}\n", "utf8");

		const detected = await detectStarter(dir);
		expect(detected.suggested).toBe("vitis-hls-new");
	});
});

describe("FPGA skills, workflows, and examples", () => {
	it("loads all 4 core FPGA skills with always:false and registers them on fpga agent", async () => {
		const agentDir = path.resolve("agents/fpga");
		const agentJson = JSON.parse(await readFile(path.join(agentDir, "agent.json"), "utf8")) as { skills: string[] };
		const expected = ["block-design-address-map", "vivado-batch", "vitis-hls", "vitis-app"];
		for (const name of expected) {
			expect(agentJson.skills).toContain(name);
		}
		expect(agentJson.skills).not.toContain("rfsoc-base-design");
		expect(agentJson.skills).not.toContain("pyrpl-fpga");

		const loaded = await loadSkills(agentDir, agentJson.skills);
		for (const name of expected) {
			const skill = loaded.find((s) => s.name === name);
			expect(skill).toBeTruthy();
			expect(skill!.always).toBe(false);
			expect(skill!.description.length).toBeGreaterThan(10);
		}
	});

	it("validates all 4 core workflows", async () => {
		const files = [
			"vivado-feature.json",
			"bd-update.json",
			"hls-kernel.json",
			"vitis-app.json",
		];
		for (const file of files) {
			const wf = JSON.parse(await readFile(path.join("workflows", file), "utf8")) as Workflow & { description?: string };
			expect(wf.description?.trim().length).toBeGreaterThan(5);
			expect(validateWorkflow(wf)).toEqual([]);
		}
	});

	if (!process.env.STARTERS_ISOLATION_CHILD) {
		it("app builds and core tests pass with examples/rfsoc and examples/pyrpl deleted in a temporary copy", async () => {
			const copyDir = await makeTempDir("starters-no-examples-");
			const root = process.cwd();
			const copyTargets = ["package.json", "tsconfig.json", "vitest.config.ts", "config.json", "src", "web", "agents", "workflows", "library", "test", "examples", "scripts", "desktop", "evals"];
			const rfsocEx = path.join(root, "examples", "rfsoc");
			const pyrplEx = path.join(root, "examples", "pyrpl");
			for (const entry of copyTargets) {
				await cp(path.join(root, entry), path.join(copyDir, entry), {
					recursive: true,
					filter: (src) => {
						if (src === rfsocEx || src.startsWith(rfsocEx + path.sep)) return false;
						if (src === pyrplEx || src.startsWith(pyrplEx + path.sep)) return false;
						if (src.includes(`${path.sep}node_modules`) || src.endsWith(`${path.sep}dist`)) return false;
						return true;
					},
				});
			}
			const linkType = process.platform === "win32" ? "junction" : "dir";
			await symlink(path.join(root, "node_modules"), path.join(copyDir, "node_modules"), linkType);
			try {
				await stat(path.join(root, "web", "node_modules"));
				await symlink(path.join(root, "web", "node_modules"), path.join(copyDir, "web", "node_modules"), linkType);
			} catch {
				// web uses root node_modules if web/node_modules does not exist
			}

			await expect(stat(path.join(copyDir, "examples/rfsoc"))).rejects.toThrow();
			await expect(stat(path.join(copyDir, "examples/pyrpl"))).rejects.toThrow();

			const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";
			const env = { ...process.env, STARTERS_ISOLATION_CHILD: "1" };

			await children.run(process.execPath, [path.join(copyDir, "node_modules/typescript/bin/tsc"), "--noEmit"], { cwd: copyDir, env });
			await children.run(npmCmd, ["run", "web:build"], { cwd: copyDir, env, shell: process.platform === "win32" });
			await children.run(
				process.execPath,
				[path.join(copyDir, "node_modules/vitest/vitest.mjs"), "run", "--testTimeout=60000", "--hookTimeout=60000", "test/starters.test.ts", "web/src/starters/starters.test.ts", "test/skills.test.ts", "test/workflow.test.ts"],
				{ cwd: copyDir, env },
			);
		}, 180_000); // copies the repo, then typecheck, web build and core tests: about 20 s alone, slower under the full suite
	}
});

describe("starter HTTP routes", () => {
	it("GET /api/starters, dryRun, apply, and outside-folder refusal", async () => {
		const dir = await makeTempDir("starter-routes-");
		await writeFile(path.join(dir, "top.cpp"), "void k() {\n#pragma HLS INTERFACE s_axilite port=return\n}\n", "utf8");
		const base = await startServer();

		const info = await fetch(`${base}/api/starters?folder=${encodeURIComponent(dir)}`).then((r) => r.json()) as {
			suggested: string | null;
			starters: { id: string }[];
		};
		expect(info.suggested).toBe("vitis-hls-new");
		expect(info.starters).toHaveLength(listStarters().length);

		const dryRes = await fetch(`${base}/api/starters/apply`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				folder: dir,
				starter: "vivado-new",
				answers: { name: "demo", part: "xczu48dr-fsvg1517-2-e", top: "demo_top", language: "sv" },
				dryRun: true,
			}),
		}).then((r) => r.json()) as { files: { path: string; status: string }[] };
		expect(dryRes.files.some((f) => f.path === "project.json" && f.status === "create")).toBe(true);
		await expect(stat(path.join(dir, "project.json"))).rejects.toThrow();

		const applyRes = await fetch(`${base}/api/starters/apply`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				folder: dir,
				starter: "vivado-new",
				answers: { name: "demo", part: "xczu48dr-fsvg1517-2-e", top: "demo_top", language: "sv" },
				dryRun: false,
			}),
		}).then((r) => r.json()) as { files: { path: string; status: string }[] };
		expect(applyRes.files.some((f) => f.path === "project.json" && f.status === "written")).toBe(true);
		expect(parseProjectConfig(await readFile(path.join(dir, "project.json"), "utf8")).ok).toBe(true);

		// Path outside folder must be refused.
		const badRes = await fetch(`${base}/api/starters/apply`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				folder: dir,
				starter: "vivado-new",
				answers: { name: "../../evil", top: "../outside" },
				dryRun: false,
			}),
		});
		expect(badRes.status).toBe(400);
	});
});

describe("factory starter build tools", () => {
	it.each(["kcu116-led-pattern", "scu35-capture-starter", "stream-counter-starter"])(
		"%s lets a chat agent run every simulation, synthesis and implementation command",
		async (name) => {
			const raw = await readFile(path.join("examples", "factory", name, "project.json"), "utf8");
			const parsed = parseProjectConfig(raw);
			expect(parsed.ok).toBe(true);
			if (!parsed.ok) return;
			const exposed = parsed.config.commands.filter((cmd) => cmd.agentTool).map((cmd) => cmd.name);
			expect(exposed).toEqual(parsed.config.commands.map((cmd) => cmd.name));
			expect(exposed).toEqual(expect.arrayContaining(["synthesis", "implementation"]));
		},
	);
});

describe("factory-project build scripts", () => {
	it("read .sv as SystemVerilog and .v as plain Verilog, and leave no .v file out", async () => {
		const { FACTORY_FILES: FACTORY_PROJECT_FILES } = await import("../src/starters/factory-files.ts");
		for (const name of ["checks/build.tcl", "checks/synth.tcl"]) {
			const file = (FACTORY_PROJECT_FILES as { path: string; content: string }[]).find((f) => f.path === name);
			if (!file) continue;
			expect(file.content).toMatch(/read_verilog -sv \$sv/);
			expect(file.content).toMatch(/read_verilog \$v\b/);
			expect(file.content).toMatch(/\*\.v\]/);
		}
	});
});
