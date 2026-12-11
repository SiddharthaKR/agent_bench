import { hlsLauncher } from "../command-presets.ts";
import { FACTORY_FILES } from "./factory-files.ts";
import { benchHeaders } from "../tbgen.ts";
import {
	assertSafeIdentifier,
	assertSafePart,
	assertSafeRelativePath,
	type DetectedDetails,
	type PlannedFile,
} from "./types.ts";

function json(value: unknown): string {
	return `${JSON.stringify(value, null, "\t")}\n`;
}

function vivadoGitignore(): string {
	return [
		".Xil/",
		"*.runs/",
		"*.cache/",
		"*.sim/",
		"*.hw/",
		"*.ip_user_files/",
		"*.jou",
		"*.log",
		"*.str",
		"reports/",
		".build/",
		"",
	].join("\n");
}

function resolvePart(answers: Record<string, string>, fallback = "xczu48dr-fsvg1517-2-e"): string {
	const raw = (answers.part ?? "").trim();
	if (!raw || raw === "custom") {
		const custom = (answers.customPart ?? "").trim();
		return custom ? assertSafePart(custom) : fallback;
	}
	return assertSafePart(raw);
}

export function buildVivadoNew(answers: Record<string, string>): PlannedFile[] {
	const name = assertSafeIdentifier(answers.name || "fpga_proj", "Project name");
	const top = assertSafeIdentifier(answers.top || `${name}_top`, "Top module");
	const part = resolvePart(answers);
	const language = (answers.language || "sv").toLowerCase();
	const ext = language === "vhdl" ? "vhd" : language === "verilog" ? "v" : "sv";

	let rtlSource: string;
	let tbSource: string;

	if (language === "vhdl") {
		rtlSource = [
			"library ieee;",
			"use ieee.std_logic_1164.all;",
			"",
			`entity ${top} is`,
			"\tport (",
			"\t\tclk : in  std_logic;",
			"\t\trst : in  std_logic;",
			"\t\ten  : in  std_logic;",
			"\t\ty   : out std_logic",
			"\t);",
			`end entity ${top};`,
			"",
			`architecture rtl of ${top} is`,
			"begin",
			"\tprocess (clk) is",
			"\tbegin",
			"\t\tif rising_edge(clk) then",
			"\t\t\tif rst = '1' then",
			"\t\t\t\ty <= '0';",
			"\t\t\telsif en = '1' then",
			"\t\t\t\ty <= '1';",
			"\t\t\tend if;",
			"\t\tend if;",
			"\tend process;",
			"end architecture rtl;",
			"",
		].join("\n");

		tbSource = [
			"library ieee;",
			"use ieee.std_logic_1164.all;",
			"",
			`entity tb_${top} is`,
			`end entity tb_${top};`,
			"",
			`architecture sim of tb_${top} is`,
			"\tsignal clk : std_logic := '0';",
			"\tsignal rst : std_logic := '1';",
			"\tsignal en  : std_logic := '0';",
			"\tsignal y   : std_logic;",
			"begin",
			"\tclk <= not clk after 5 ns;",
			`\tdut: entity work.${top} port map (clk => clk, rst => rst, en => en, y => y);`,
			"\tprocess is",
			"\tbegin",
			"\t\twait for 20 ns;",
			"\t\trst <= '0';",
			"\t\ten <= '1';",
			"\t\twait for 20 ns;",
			"\t\tassert y = '1' report \"FAIL y\" severity failure;",
			"\t\treport \"PASS\" severity note;",
			"\t\twait;",
			"\tend process;",
			"end architecture sim;",
			"",
		].join("\n");
	} else {
		const isSv = ext === "sv";
		rtlSource = [
			`module ${top} (`,
			`\tinput  ${isSv ? "logic" : "wire"} clk,`,
			`\tinput  ${isSv ? "logic" : "wire"} rst,`,
			`\tinput  ${isSv ? "logic" : "wire"} en,`,
			`\toutput ${isSv ? "logic" : "reg "} y`,
			");",
			`\t${isSv ? "always_ff" : "always"} @(posedge clk) begin`,
			"\t\tif (rst) y <= 1'b0;",
			"\t\telse if (en) y <= 1'b1;",
			"\tend",
			"endmodule",
			"",
		].join("\n");

		// Use src/tbgen.ts benchHeaders to inspect ports and generate matching testbench wiring.
		const headers = benchHeaders(rtlSource);
		const ports = headers?.[0]?.ports ?? [];
		const decls = ports.map((p) => `\t${p.direction === "output" ? "wire" : "reg "} ${p.range ? `${p.range} ` : ""}${p.name};`);
		const conns = ports.map((p) => `\t\t.${p.name}(${p.name})`);
		tbSource = [
			"`timescale 1ns/1ps",
			`module tb_${top};`,
			...decls,
			"",
			`\t${top} dut (`,
			conns.join(",\n"),
			"\t);",
			"",
			"\tinitial clk = 1'b0;",
			"\talways #5 clk = ~clk;",
			"",
			"\tinitial begin",
			`\t\t$dumpfile("tb_${top}.vcd");`,
			`\t\t$dumpvars(0, tb_${top});`,
			"\t\trst = 1'b1;",
			"\t\ten = 1'b0;",
			"\t\trepeat (2) @(posedge clk);",
			"\t\t@(negedge clk);",
			"\t\trst = 1'b0;",
			"\t\ten = 1'b1;",
			"\t\trepeat (2) @(posedge clk);",
			"\t\tif (y !== 1'b1) begin",
			"\t\t\t$display(\"FAIL y expected 1 got %b\", y);",
			"\t\t\t$finish(1);",
			"\t\tend",
			"\t\t$display(\"PASS\");",
			"\t\t$finish;",
			"\tend",
			"endmodule",
			"",
		].join("\n");
	}

	const xdc = [
		`# Clock constraint for ${top} (${part})`,
		"# TODO: update the clock period (ns) and pin constraints for your board.",
		"create_clock -period 10.000 -name sys_clk [get_ports clk]",
		"",
	].join("\n");

	const createTcl = [
		`create_project ${name} ./vivado_proj -part ${part} -force`,
		`add_files [glob -nocomplain src/*.${ext}]`,
		`add_files -fileset sim_1 [glob -nocomplain tb/*.${ext}]`,
		`add_files -fileset constrs_1 [glob -nocomplain constraints/*.xdc]`,
		`set_property top ${top} [current_fileset]`,
		`set_property top tb_${top} [get_filesets sim_1]`,
		"update_compile_order -fileset sources_1",
		"exit",
		"",
	].join("\n");

	const buildTcl = [
		"file mkdir reports",
		"open_project ./vivado_proj/${name}.xpr".replace("${name}", name),
		"reset_run synth_1",
		"launch_runs synth_1 -jobs 4",
		"wait_on_run synth_1",
		"open_run synth_1",
		"report_utilization -file reports/utilization_synth.rpt",
		"launch_runs impl_1 -to_step write_bitstream -jobs 4",
		"wait_on_run impl_1",
		"open_run impl_1",
		"report_timing_summary -file reports/timing_summary.rpt",
		"report_utilization -file reports/utilization_impl.rpt",
		"exit",
		"",
	].join("\n");

	const simCmd = language === "vhdl"
		? `xvhdl src/${top}.vhd tb/tb_${top}.vhd && xelab -debug typical tb_${top} -s ${top}_sim && xsim ${top}_sim -runall`
		: `xvlog ${language === "sv" ? "-sv " : ""}src/${top}.${ext} tb/tb_${top}.${ext} && xelab -debug typical tb_${top} -s ${top}_sim && xsim ${top}_sim -runall`;

	const projectJson = json({
		commands: {
			sim: { run: simCmd, label: "Sim (xsim)", seconds: 600 },
			sim_icarus: {
				run: `iverilog -g2012 -o .build/sim.vvp src/${top}.${ext} tb/tb_${top}.${ext} && vvp .build/sim.vvp`,
				label: "Sim (Icarus)",
				seconds: 120,
			},
			synth: { run: "vivado -mode batch -source scripts/build.tcl", label: "Build & Synth", seconds: 3600 },
			impl: {
				run: `vivado -mode batch -eval "open_project vivado_proj/${name}.xpr; launch_runs impl_1 -jobs 4; wait_on_run impl_1; exit"`,
				label: "Impl",
				seconds: 3600,
			},
			timing: {
				run: `vivado -mode batch -eval "open_project vivado_proj/${name}.xpr; open_run impl_1; report_timing_summary -file reports/timing_summary.rpt; exit"`,
				label: "Timing report",
				seconds: 600,
			},
			bitstream: {
				run: `vivado -mode batch -eval "open_project vivado_proj/${name}.xpr; launch_runs impl_1 -to_step write_bitstream -jobs 4; wait_on_run impl_1; exit"`,
				label: "Bitstream",
				seconds: 3600,
			},
		},
		agentTools: ["sim", "sim_icarus"],
	});

	const agentsMd = [
		`# ${name}`,
		"",
		`- Part: \`${part}\``,
		`- Top module: \`${top}\` (\`src/${top}.${ext}\`)`,
		`- Testbench: \`tb/tb_${top}.${ext}\``,
		"",
		"## Build & simulate",
		"- Create Vivado project: `vivado -mode batch -source scripts/create_project.tcl`",
		"- Full build (synth, impl, bitstream, reports): `vivado -mode batch -source scripts/build.tcl`",
		"- Quick simulation: use `sim_icarus` (Icarus) or `sim` (Vivado xsim).",
		"",
		"## Conventions",
		"- Keep all RTL under `src/`, testbenches under `tb/`, constraints under `constraints/`.",
		"- Write timing and utilization reports into `reports/`.",
		"",
	].join("\n");

	return [
		{ path: `src/${top}.${ext}`, content: rtlSource },
		{ path: `tb/tb_${top}.${ext}`, content: tbSource },
		{ path: `constraints/${top}.xdc`, content: xdc },
		{ path: "scripts/create_project.tcl", content: createTcl },
		{ path: "scripts/build.tcl", content: buildTcl },
		{ path: "project.json", content: projectJson },
		{ path: "AGENTS.md", content: agentsMd },
		{ path: ".gitignore", content: vivadoGitignore() },
	];
}

export function buildVivadoExisting(answers: Record<string, string>, detected: DetectedDetails): PlannedFile[] {
	const xpr = detected.xprFile;
	const tcl = detected.tclFile;
	const part = answers.part ? resolvePart(answers) : (detected.part ?? "unknown");
	const top = answers.top ? assertSafeIdentifier(answers.top, "Top module") : (detected.top ?? "top");
	const bds = detected.bds ?? [];
	const ips = detected.ips ?? [];

	const openCmd = xpr
		? `open_project ${xpr}`
		: tcl
			? `source ${tcl}`
			: "open_project design.xpr";

	const exportBdTcl = [
		openCmd,
		"file mkdir bd",
		...(bds.length
			? bds.map((bd) => `open_bd_design [get_files ${bd}.bd]\nwrite_bd_tcl -force bd/${bd}.tcl`)
			: [
				"foreach bd_file [get_files -quiet *.bd] {",
				"\topen_bd_design $bd_file",
				"\tset bd_name [file rootname [file tail $bd_file]]",
				"\twrite_bd_tcl -force bd/${bd_name}.tcl",
				"}",
			]),
		"exit",
		"",
	].join("\n");

	const projectJson = json({
		commands: {
			synth: {
				run: `vivado -mode batch -eval "${openCmd}; reset_run synth_1; launch_runs synth_1 -jobs 4; wait_on_run synth_1; exit"`,
				label: "Synth",
				seconds: 3600,
			},
			impl: {
				run: `vivado -mode batch -eval "${openCmd}; launch_runs impl_1 -to_step write_bitstream -jobs 4; wait_on_run impl_1; exit"`,
				label: "Impl & Bitstream",
				seconds: 7200,
			},
			timing: {
				run: `vivado -mode batch -eval "${openCmd}; open_run impl_1; report_timing_summary -file timing.rpt; exit"`,
				label: "Timing report",
				seconds: 600,
			},
			export_bd: {
				run: "vivado -mode batch -source scripts/export_bd.tcl",
				label: "Export BD Tcl",
				seconds: 600,
			},
		},
		agentTools: [],
	});

	const agentsMd = [
		"# Existing Vivado Project",
		"",
		`- Project entry: \`${xpr ?? tcl ?? "(not detected)"}\``,
		`- Part: \`${part}\``,
		`- Top module: \`${top}\``,
		`- Block designs: ${bds.length ? bds.map((b) => `\`${b}\``).join(", ") : "none detected"}`,
		`- IPs: ${ips.length ? ips.slice(0, 20).map((ip) => `\`${ip}\``).join(", ") : "none detected"}`,
		"",
		"## Workflow",
		"- Export block designs to text before committing: `vivado -mode batch -source scripts/export_bd.tcl`.",
		"- Run synthesis/implementation in batch mode via `project.json` commands.",
		"",
	].join("\n");

	return [
		{ path: "project.json", content: projectJson },
		{ path: "scripts/export_bd.tcl", content: exportBdTcl },
		{ path: "AGENTS.md", content: agentsMd },
		{ path: ".gitignore", content: vivadoGitignore() },
	];
}

export function buildVivadoBdRef(detected: DetectedDetails): PlannedFile[] {
	const bdTcl = detected.bdTclFile ?? detected.tclFile ?? "base.tcl";
	const bdName = detected.bds?.[0] ?? pathBasenameNoExt(bdTcl);
	const xprPath = `./${bdName}/${bdName}.xpr`;
	const bdPath = `./${bdName}/${bdName}.srcs/sources_1/bd/${bdName}/${bdName}.bd`;
	const freeRange = detected.freeAddressRange ?? "0x80000000 (64K)";
	const part = detected.part ?? "unknown";
	const top = detected.top ?? `${bdName}_wrapper`;
	const ips = detected.ips ?? [];

	const buildCmd = detected.buildScript
		? `vivado -mode batch -source ${detected.buildScript} -notrace`
		: detected.makefile
			? "make"
			: `vivado -mode batch -eval "open_project ${xprPath}; launch_runs impl_1 -to_step write_bitstream -jobs 4; wait_on_run impl_1; exit"`;

	const timingCmd = detected.timingScript
		? `vivado -mode batch -source ${detected.timingScript} -notrace`
		: `vivado -mode batch -eval "open_project ${xprPath}; open_run impl_1; report_timing_summary -file timing.rpt; exit"`;

	const xsaCmd = detected.handoffScript
		? `vivado -mode batch -source ${detected.handoffScript} -notrace`
		: `vivado -mode batch -eval "open_project ${xprPath}; write_hw_platform -fixed -include_bit -force -file ${bdName}.xsa; exit"`;

	const projectJson = json({
		commands: {
			block_design: { run: `vivado -mode batch -source ${bdTcl} -notrace`, label: "Build BD", seconds: 3600 },
			build: { run: buildCmd, label: "Build bitstream", seconds: 7200 },
			timing: { run: timingCmd, label: "Check timing", seconds: 600 },
			xsa: { run: xsaCmd, label: "Export XSA", seconds: 600 },
			validate_bd: {
				run: `vivado -mode batch -eval "open_project ${xprPath}; open_bd_design ${bdPath}; validate_bd_design; exit"`,
				label: "Validate BD",
				seconds: 600,
			},
			bd_image: {
				run: `vivado -mode batch -eval "open_project ${xprPath}; open_bd_design ${bdPath}; write_bd_layout -force -format svg bd.svg; exit"`,
				label: "Export BD SVG",
				seconds: 600,
			},
		},
		agentTools: ["timing", "validate_bd"],
	});

	const scriptsList = [
		`- Block design Tcl: \`${bdTcl}\``,
		detected.buildScript ? `- Build script: \`${detected.buildScript}\`` : null,
		detected.timingScript ? `- Timing script: \`${detected.timingScript}\`` : null,
		detected.handoffScript ? `- Handoff script: \`${detected.handoffScript}\`` : null,
		detected.makefile ? `- Makefile: \`${detected.makefile}\`` : null,
	].filter(Boolean);

	const agentsMd = [
		`# Vivado Block-Design Reference (${bdName})`,
		"",
		`- Part: \`${part}\`${detected.boardPart ? ` (Board: \`${detected.boardPart}\`)` : ""}`,
		`- Top module: \`${top}\``,
		`- Block design(s): ${detected.bds?.length ? detected.bds.map((b) => `\`${b}\``).join(", ") : `\`${bdName}\``}`,
		...scriptsList,
		`- Detected IPs: ${ips.length ? ips.slice(0, 20).map((ip) => `\`${ip}\``).join(", ") : "none detected"}`,
		"",
		"## Address Map",
		`- Suggested free 64K AXI-Lite slot: \`${freeRange}\`.`,
		"- Keep all `assign_bd_address` offsets non-overlapping and re-run `validate_bd` after edits.",
		"",
		"## Workflow",
		`- Keep block design changes in \`${bdTcl}\` (or re-export with \`write_bd_tcl\`).`,
		"- Run `validate_bd` before full bitstream builds and verify `timing` after implementation.",
		"",
	].join("\n");

	return [
		{ path: "project.json", content: projectJson },
		{ path: "AGENTS.md", content: agentsMd },
	];
}

function pathBasenameNoExt(filePath: string): string {
	const base = filePath.split(/[\\/]/).pop() ?? filePath;
	return base.replace(/\.[^.]+$/, "") || "design";
}

export function buildVitisHlsNew(answers: Record<string, string>): PlannedFile[] {
	const name = assertSafeIdentifier(answers.name || "hls_proj", "Project name");
	const top = assertSafeIdentifier(answers.top || "kernel_top", "Top function");
	const part = resolvePart(answers);
	const clock = String(Number(answers.clock || "10") || 10);
	const ifaceMode = answers.interfaceMode === "m_axi" ? "m_axi" : "axis";

	const header = ifaceMode === "axis"
		? [
			"#pragma once",
			"#include <stdint.h>",
			"#include <hls_stream.h>",
			"",
			`void ${top}(hls::stream<int32_t> &in_stream, hls::stream<int32_t> &out_stream, int len);`,
			"",
		].join("\n")
		: [
			"#pragma once",
			"#include <stdint.h>",
			"",
			`void ${top}(const int32_t *in_buf, int32_t *out_buf, int len);`,
			"",
		].join("\n");

	const cpp = ifaceMode === "axis"
		? [
			`#include "${top}.h"`,
			"",
			`void ${top}(hls::stream<int32_t> &in_stream, hls::stream<int32_t> &out_stream, int len) {`,
			"#pragma HLS INTERFACE axis port=in_stream",
			"#pragma HLS INTERFACE axis port=out_stream",
			"#pragma HLS INTERFACE s_axilite port=len bundle=control",
			"#pragma HLS INTERFACE s_axilite port=return bundle=control",
			"\tfor (int i = 0; i < len; ++i) {",
			"#pragma HLS PIPELINE II=1",
			"\t\tout_stream.write(in_stream.read() + 1);",
			"\t}",
			"}",
			"",
		].join("\n")
		: [
			`#include "${top}.h"`,
			"",
			`void ${top}(const int32_t *in_buf, int32_t *out_buf, int len) {`,
			"#pragma HLS INTERFACE m_axi port=in_buf offset=slave bundle=gmem0 depth=64",
			"#pragma HLS INTERFACE m_axi port=out_buf offset=slave bundle=gmem1 depth=64",
			"#pragma HLS INTERFACE s_axilite port=len bundle=control",
			"#pragma HLS INTERFACE s_axilite port=return bundle=control",
			"\tfor (int i = 0; i < len; ++i) {",
			"#pragma HLS PIPELINE II=1",
			"\t\tout_buf[i] = in_buf[i] + 1;",
			"\t}",
			"}",
			"",
		].join("\n");

	// The header lives in src/ and the testbench in tb/, so include it by relative path. Never include the .cpp:
	// the top file is compiled on its own too, and the function would be defined twice.
	const tb = ifaceMode === "axis"
		? [
			"#include <iostream>",
			`#include "../src/${top}.h"`,
			"",
			"int main() {",
			"\tconst int N = 8;",
			"\thls::stream<int32_t> in_stream, out_stream;",
			"\tfor (int i = 0; i < N; ++i) in_stream.write(i);",
			`\t${top}(in_stream, out_stream, N);`,
			"\tfor (int i = 0; i < N; ++i) {",
			"\t\tconst int32_t got = out_stream.read();",
			"\t\tif (got != i + 1) {",
			"\t\t\tstd::cerr << \"FAIL at index \" << i << \": got \" << got << \"\\n\";",
			"\t\t\treturn 1;",
			"\t\t}",
			"\t}",
			"\tstd::cout << \"PASS\\n\";",
			"\treturn 0;",
			"}",
			"",
		].join("\n")
		: [
			"#include <iostream>",
			`#include "../src/${top}.h"`,
			"",
			"int main() {",
			"\t// Co-simulation reads depth (64) elements per m_axi port, so the buffers must be at least that large.",
			"\tconst int DEPTH = 64, N = 8;",
			"\tint32_t in_data[DEPTH] = {}, out_data[DEPTH] = {};",
			"\tfor (int i = 0; i < N; ++i) in_data[i] = i;",
			`\t${top}(in_data, out_data, N);`,
			"\tfor (int i = 0; i < N; ++i) {",
			"\t\tif (out_data[i] != in_data[i] + 1) {",
			"\t\t\tstd::cerr << \"FAIL at index \" << i << \"\\n\";",
			"\t\t\treturn 1;",
			"\t\t}",
			"\t}",
			"\tstd::cout << \"PASS\\n\";",
			"\treturn 0;",
			"}",
			"",
		].join("\n");

	const hlsTcl = [
		`open_project -reset ${name}`,
		`set_top ${top}`,
		`add_files src/${top}.cpp`,
		`add_files -tb tb/tb_${top}.cpp`,
		"open_solution -reset solution1",
		`set_part {${part}}`,
		`create_clock -period ${clock} -name default`,
		"csim_design",
		"csynth_design",
		"cosim_design",
		"export_design -format ip_catalog",
		"exit",
		"",
	].join("\n");

	const hlsCfg = [
		`part=${part}`,
		"",
		"[hls]",
		`flow_target=vivado`,
		`syn.top=${top}`,
		`syn.file=src/${top}.cpp`,
		`tb.file=tb/tb_${top}.cpp`,
		`clock=${clock}ns`,
		"csim.O=true",
		"",
	].join("\n");

	const projectJson = json({
		commands: {
			csim: { run: "vitis-run --mode hls --csim --config hls_config.cfg --work_dir hls_ws", label: "C Sim", seconds: 600 },
			csynth: { run: "v++ -c --mode hls --config hls_config.cfg --work_dir hls_ws", label: "C Synth", seconds: 1800 },
			cosim: { run: "vitis-run --mode hls --cosim --config hls_config.cfg --work_dir hls_ws", label: "Co-sim (after C Synth)", seconds: 1800 },
			package: { run: "vitis-run --mode hls --package --config hls_config.cfg --work_dir hls_ws", label: "Export IP (after C Synth)", seconds: 1800 },
			full_tcl: { run: `${hlsLauncher} scripts/hls.tcl`, label: "Full flow (Tcl script)", seconds: 3600 },
		},
		agentTools: ["csim"],
	});

	const agentsMd = [
		`# ${name} (Vitis HLS)`,
		"",
		`- Top function: \`${top}\` (\`src/${top}.cpp\`, \`src/${top}.h\`)`,
		`- Testbench: \`tb/tb_${top}.cpp\` (returns non-zero on golden mismatch)`,
		`- Part: \`${part}\`, target clock: \`${clock} ns\`, interface: \`${ifaceMode}\``,
		"",
		"## Flows",
		"- Per step (Vitis 2023.2+, same --work_dir each time): C sim `vitis-run --mode hls --csim --config hls_config.cfg --work_dir hls_ws`, C synthesis `v++ -c --mode hls --config hls_config.cfg --work_dir hls_ws`, then co-sim `vitis-run --mode hls --cosim ...` and IP export `vitis-run --mode hls --package ...`.",
		`- Whole Tcl script: \`${hlsLauncher} scripts/hls.tcl\`. vitis_hls was removed in 2025.2; vitis-run --mode hls --tcl runs the same script.`,
		"",
	].join("\n");

	return [
		{ path: `src/${top}.h`, content: header },
		{ path: `src/${top}.cpp`, content: cpp },
		{ path: `tb/tb_${top}.cpp`, content: tb },
		{ path: "scripts/hls.tcl", content: hlsTcl },
		{ path: "hls_config.cfg", content: hlsCfg },
		{ path: "project.json", content: projectJson },
		{ path: "AGENTS.md", content: agentsMd },
	];
}

export function buildVitisApp(answers: Record<string, string>): PlannedFile[] {
	const xsa = assertSafeRelativePath(answers.xsa || "hw/base.xsa", "XSA path");
	const processor = assertSafeIdentifier(answers.processor || "psu_cortexa53_0", "Processor");
	const osName = assertSafeIdentifier(answers.os || "standalone", "OS");

	const pyScript = [
		"import os",
		"import vitis",
		"",
		"client = vitis.create_client()",
		"client.set_workspace(path=\"./vitis_ws\")",
		`platform = client.create_platform_component(name="platform", hw_design="${xsa}", os="${osName}", cpu="${processor}")`,
		"platform.build()",
		"# Vitis names the domain <os>_<cpu> and exports the platform to <workspace>/<name>/export/<name>/<name>.xpfm.",
		`xpfm = os.path.abspath("./vitis_ws/platform/export/platform/platform.xpfm")`,
		`app = client.create_app_component(name="app", platform=xpfm, domain="${osName}_${processor}")`,
		"app.import_files(from_loc=\"src\", files=[\"main.c\"])",
		"app.build()",
		"vitis.dispose()",
		"",
	].join("\n");

	const xsctTcl = [
		"setws ./vitis_ws",
		`platform create -name platform -hw ${xsa} -proc ${processor} -os ${osName} -out ./vitis_ws`,
		"platform generate",
		"app create -name app -platform platform -template {Empty Application(C)}",
		"importsources -name app -path ./src",
		"app build -name app",
		"exit",
		"",
	].join("\n");

	const mainC = [
		"#include <stdio.h>",
		"#include \"xparameters.h\"",
		"#include \"xil_io.h\"",
		"#include \"xil_printf.h\"",
		"",
		"#ifndef XPAR_AXI_BASEADDR",
		"#define XPAR_AXI_BASEADDR 0x80000000U",
		"#endif",
		"",
		"int main(void) {",
		"\txil_printf(\"Hello from Vitis app\\r\\n\");",
		"\tXil_Out32(XPAR_AXI_BASEADDR, 0x00000001U);",
		"\tu32 val = Xil_In32(XPAR_AXI_BASEADDR);",
		"\txil_printf(\"Read back 0x%08x\\r\\n\", val);",
		"\treturn 0;",
		"}",
		"",
	].join("\n");

	const projectJson = json({
		commands: {
			platform: { run: "vitis -s scripts/create_platform_app.py", label: "Create platform & app", seconds: 1800 },
			build: { run: "vitis -s scripts/create_platform_app.py", label: "Build app", seconds: 1200 },
			clean: { run: "node -e \"require('fs').rmSync('vitis_ws', { recursive: true, force: true })\"", label: "Clean workspace", seconds: 60 },
		},
		agentTools: [],
	});

	const agentsMd = [
		"# Vitis Application",
		"",
		`- XSA: \`${xsa}\``,
		`- Processor: \`${processor}\``,
		`- OS: \`${osName}\``,
		"",
		"## Build",
		"- Unified Python API: `vitis -s scripts/create_platform_app.py`",
		"- Classic XSCT: `xsct scripts/create_platform_app.tcl` (deprecated in 2025.2 but still works).",
		"- On Windows keep the project path short (for example C:/work/app): the board support package build fails on paths near the 260-character limit.",
		"- Use `xparameters.h` base addresses with `Xil_In32` / `Xil_Out32`.",
		"",
	].join("\n");

	return [
		{ path: "scripts/create_platform_app.py", content: pyScript },
		{ path: "scripts/create_platform_app.tcl", content: xsctTcl },
		{ path: "src/main.c", content: mainC },
		{ path: "project.json", content: projectJson },
		{ path: "AGENTS.md", content: agentsMd },
	];
}

export function buildGitHdlRepo(answers: Record<string, string>, detected: DetectedDetails): PlannedFile[] {
	const hdlDirs = detected.hdlDirs?.length ? detected.hdlDirs : ["rtl"];
	const primaryHdlDir = hdlDirs[0]!;
	const tbDir = detected.tbDirs?.[0] ?? "tb";
	const mod = answers.module ? assertSafeIdentifier(answers.module, "Module") : (detected.hdlModules?.[0] ?? "top");
	const buildScript = detected.buildScript;

	const matchingTb = detected.testbenches?.find((t) => t.includes(mod)) ?? `${tbDir}/tb_${mod}.v`;
	const srcPath = primaryHdlDir === "." ? `${mod}.v` : `${primaryHdlDir}/${mod}.v`;
	const incFlags = hdlDirs.map((d) => `-I ${d}`).join(" ");
	const lintGlobs = hdlDirs.map((d) => (d === "." ? "*.v" : `${d}/*.v`)).join(" ");

	const commands: Record<string, { run: string; label: string; seconds: number }> = {
		sim: {
			run: `iverilog -g2012 ${incFlags} -o .build/${mod}.vvp ${srcPath} ${matchingTb} && vvp .build/${mod}.vvp`,
			label: `Sim (${mod})`,
			seconds: 120,
		},
		lint: {
			run: `iverilog -g2012 -Wall -o .build/lint.vvp ${lintGlobs}`,
			label: "Lint RTL (Icarus)",
			seconds: 120,
		},
	};
	if (buildScript) {
		const run = buildScript.toLowerCase() === "makefile"
			? "make"
			: buildScript.endsWith(".tcl")
				? `vivado -mode batch -source ${buildScript}`
				: buildScript;
		commands.build = { run, label: "Full build", seconds: 7200 };
	}

	const projectJson = json({
		commands,
		agentTools: ["sim", "lint"],
	});

	const modulesList = detected.hdlModules?.length
		? detected.hdlModules.slice(0, 15).map((m) => `\`${m}\``).join(", ")
		: "none detected";

	const agentsMd = [
		"# Git HDL Repository",
		"",
		"## Structure",
		`- HDL folders: ${hdlDirs.map((d) => `\`${d}/\``).join(", ")}`,
		`- Testbench folders: ${detected.tbDirs?.length ? detected.tbDirs.map((d) => `\`${d}/\``).join(", ") : "`tb/` (none detected yet)"}`,
		`- Sample modules: ${modulesList}`,
		buildScript ? `- Build script: \`${buildScript}\`` : "- Build script: none detected",
		"",
		"## Commands & Workflow",
		"- Use `lint` and `sim` (Icarus Verilog) to check RTL changes quickly.",
		"- Review `git diff` before committing; keep generated `.build/` and `.vvp`/`.vcd` files untracked.",
		"",
	].join("\n");

	return [
		{ path: "project.json", content: projectJson },
		{ path: "AGENTS.md", content: agentsMd },
	];
}

export function buildFactoryProject(answers: Record<string, string>): PlannedFile[] {
	const raw = (answers.part ?? "").trim();
	const custom = (answers.customPart ?? "").trim();
	const chosen = raw === "custom" ? custom : raw;
	const part = chosen ? assertSafePart(chosen) : "";
	return FACTORY_FILES.map(({ path: filePath, content }) => ({
		path: filePath,
		// A blank choice leaves <PART> for the user. The header comment is rewritten too, since implementation.mjs refuses any <PART> left in the file.
		content: part && filePath === "checks/build.tcl"
			? content
				.replace("-part <PART>", `-part ${part}`)
				.replace("Fill the placeholders: <PART> (e.g. xcku5p-ffvb676-2-e), <TOP>", "Fill the placeholder: <TOP>")
			: content,
	}));
}
