// Extracts Verilog/SV module port headers (including non-ANSI) and writes xsim VCD dump Tcl scripts; used by tb_skeleton.
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { parseVerilogPorts } from "./repo-map.ts";
import { designHeaders } from "./tools/interface.ts";

function expandNonAnsiModule(original: string, prefix: string, portList: string, body: string): string {
	if (/\b(input|output|inout)\b/.test(portList)) return original;

	const ports = parseVerilogPorts(portList);
	const declared = new Map<string, string>();
	for (const match of body.matchAll(/\b(input|output|inout)\s+([^;]+);/g)) {
		const parsed = designHeaders(`module ports(${match[1]} ${match[2]}); endmodule`)?.[0];
		for (const port of parsed?.ports ?? []) {
			const headerPort = [port.direction, port.signed ? "signed" : "", port.range, port.name].filter(Boolean).join(" ");
			declared.set(port.name, headerPort);
		}
	}

	if (!ports.every(portName => declared.has(portName))) return original;
	return `${prefix}(${ports.map(portName => declared.get(portName)).join(",")});${body}endmodule`;
}

/** Parse module headers from Verilog/SV source, falling back to expanding non-ANSI port lists. */
export function benchHeaders(source: string) {
	const ansi = designHeaders(source);
	if (ansi) return ansi;

	// Strip comments before matching non-ANSI module headers and body port declarations.
	const stripped = source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, " ");
	const expanded = stripped.replace(
		/(\bmodule\s+[\w$]+\s*)\(([\w$,\s]+)\)\s*;([\s\S]*?)\bendmodule\b/g,
		expandNonAnsiModule,
	);
	return designHeaders(expanded);
}

export const DUMP_SCRIPT_NAME = "dump_vcd.tcl";
export const DUMP_SCRIPT_BODY = "open_vcd dump.vcd\nlog_vcd [get_objects -r /*]\nrun all\nclose_vcd\n";
/** Write a default xsim VCD dump script next to `testbench` if one does not already exist. */
export async function writeDumpScript(testbench: string): Promise<void> {
	const scriptPath = path.join(path.dirname(testbench), DUMP_SCRIPT_NAME);
	const scriptBody = DUMP_SCRIPT_BODY;
	try {
		await writeFile(scriptPath, scriptBody, { flag: "wx" });
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
	}
}

/** The reset input among a module's inputs, by its conventional name, and whether it is active low. Shared by the bench tools. */
export function resetPortOf(inputs: readonly string[]): { name: string; activeLow: boolean } | undefined {
	const name = inputs.find((port) => /^(?:aresetn|(?:rst|reset)(?:n|_n)?(?:_i)?)$/i.test(port));
	return name === undefined ? undefined : { name, activeLow: /^(?:a?reset|rst)_?n/i.test(name) };
}

export type BenchHeader = NonNullable<ReturnType<typeof benchHeaders>>[number];
const CLOCK_NAME = /^(?:clk|clock)|(?:clk|clock)$|^(?:clk|clock)_i$/i;

/**
 * The parts of a bench both tb_skeleton and the Factory's reproducer bench share: the clock and reset inputs, the
 * localparams the port ranges need (with any instance overrides), the port declarations and the DUT instance.
 */
export function benchFrame(header: BenchHeader, overrides: Readonly<Record<string, string>> = {}) {
	const inputs = header.ports.filter((port) => port.direction === "input");
	const clock = inputs.find((port) => CLOCK_NAME.test(port.name));
	const resetPort = resetPortOf(inputs.map((port) => port.name));
	const reset = resetPort && inputs.find((port) => port.name === resetPort.name);
	const needed = new Set(header.ports.flatMap((port) => port.range.match(/[a-zA-Z_][\w$]*/g) ?? []));
	const parameters = header.parameters.map((value) => {
		const name = /([a-zA-Z_][\w$]*)\s*=/.exec(value)?.[1] ?? "";
		return { name, value: Object.hasOwn(overrides, name) ? value.replace(/=[\s\S]*$/, `= ${overrides[name]}`) : value };
	});
	let previous = -1;
	while (previous !== needed.size) {
		previous = needed.size;
		for (const parameter of parameters) if (needed.has(parameter.name)) {
			for (const name of parameter.value.match(/[a-zA-Z_][\w$]*/g) ?? []) needed.add(name);
		}
	}
	const localparams = parameters.filter((parameter) => needed.has(parameter.name)).map((parameter) => `localparam ${parameter.value};`);
	const declarations = header.ports.map((port) => `${[port.direction === "input" ? "reg" : "wire", port.signed ? "signed" : "", port.range, port.name].filter(Boolean).join(" ")};`);
	const assigned = Object.entries(overrides);
	const instance = [`${header.name}${assigned.length ? ` #(${assigned.map(([name, value]) => `.${name}(${value})`).join(", ")})` : ""} dut (`, ...header.ports.map((port, index) => `\t.${port.name}(${port.name})${index < header.ports.length - 1 ? "," : ""}`), ");"];
	return { inputs, clock, reset, activeLow: resetPort?.activeLow ?? false, localparams, declarations, instance };
}

/** REL3-A6 S2: the statements a Factory bench writer may put in the harness bench's CHECKS section. */
export interface HarnessSubset { drive: string[]; checks: string[]; counters: string[]; harness: string[]; outputs: string[]; limit: number }
const SUBSET_LINE = /^\s*\/\/ harness subset: drive ([^;]*); check ([^;]*); counters ([^;]*); harness ([^;]*); limit (\d+)\s*$/m;

/** The subset a harness bench declares, if the file is one. Its declaration sits outside the section a writer may change. */
export function harnessSubset(text: string): HarnessSubset | undefined {
	const m = SUBSET_LINE.exec(text);
	if (!m) return undefined;
	const list = (value: string) => value.trim().split(/\s+/).filter(Boolean);
	const outputs = list(m[2]!);
	return { drive: list(m[1]!), checks: outputs.map((name) => `check_${name}`), outputs, counters: list(m[3]!), harness: list(m[4]!), limit: Number(m[5]) };
}

/**
 * REL3-A6 S2: renders the Factory's reproducer bench for a synchronous, single-clock, rising-edge design. The harness owns
 * the timescale, declarations, clock, reset, DUT instance, drive and sample timing, one check task per output, the
 * watchdog and the verdict. A writer fills only the CHECKS section, through tb_checks, with the subset declared here.
 */
/**
 * REL3-A6 s2-1: the edge text a reproducer bench is judged by. A wrapper has no clocked process of its own: its clock
 * reaches processes through named connections such as `.clk(clk)`. Each child module the lookup finds (project modules
 * only) adds its own `posedge`/`negedge` uses of the connected port, renamed to `clock`, to a bounded depth. A
 * positional or unknown connection adds nothing, so the existing reasons still apply.
 */
export function clockEdgeSource(source: string, clock: string, lookup: (module: string) => string | undefined, depth = 4): string {
	const edges: string[] = [];
	const visit = (text: string, port: string, level: number, seen: Set<string>) => {
		const clean = text.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/\/\/[^\n]*/g, " ");
		for (const edge of clean.match(new RegExp(`\\b(?:posedge|negedge)\\s+${port}\\b`, "g")) ?? []) edges.push(edge.replace(/\s+\S+$/, ` ${clock}`));
		if (level >= depth) return;
		const body = clean.replace(/^[\s\S]*?\bmodule\b[\s\S]*?\)\s*;/, "");
		const instance = /\b([A-Za-z_]\w*)\s*(?:#\s*\((?:[^()]|\([^()]*\))*\)\s*)?([A-Za-z_]\w*)\s*\(((?:[^()]|\([^()]*\))*)\)\s*;/g;
		for (const [, module, , ports] of body.matchAll(instance)) {
			if (seen.has(module!)) continue;
			const child = lookup(module!);
			if (!child) continue;
			for (const [, childPort] of ports!.matchAll(new RegExp(`\\.([A-Za-z_]\\w*)\\s*\\(\\s*${port}\\s*\\)`, "g"))) visit(child, childPort!, level + 1, new Set([...seen, module!]));
		}
	};
	visit(source, clock, 0, new Set());
	return [source, ...edges].join("\n");
}

export function renderReproducerBench(header: BenchHeader, source: string, overrides: Readonly<Record<string, string>> = {}, limit = 4096): { ok: true; text: string; subset: HarnessSubset } | { ok: false; reason: string } {
	const frame = benchFrame(header, overrides);
	const clocks = frame.inputs.filter((port) => CLOCK_NAME.test(port.name));
	if (clocks.length !== 1 || !frame.clock) return { ok: false, reason: clocks.length ? `it has several clock inputs (${clocks.map((port) => port.name).join(", ")})` : "it has no clock input" };
	const clock = frame.clock.name;
	if (header.ports.some((port) => port.direction === "inout")) return { ok: false, reason: "it has inout ports" };
	if (new RegExp(`\\bnegedge\\s+${clock}\\b`).test(source)) return { ok: false, reason: `it uses the falling edge of ${clock}` };
	if (!new RegExp(`\\bposedge\\s+${clock}\\b`).test(source)) return { ok: false, reason: `no process runs on the rising edge of ${clock}` };
	const outputs = header.ports.filter((port) => port.direction === "output");
	if (!outputs.length) return { ok: false, reason: "it has no outputs to check" };
	const unresolved = header.ports.flatMap((port) => port.range.replace(/\$\w+/g, "").match(/[a-zA-Z_][\w$]*/g) ?? []).filter((name) => !header.parameters.some((value) => new RegExp(`\\b${name}\\s*=`).test(value)));
	if (unresolved.length) return { ok: false, reason: `its port widths use ${[...new Set(unresolved)].join(", ")}, which its header does not define` };
	const reset = frame.reset?.name;
	const drive = frame.inputs.filter((port) => port.name !== clock && port.name !== reset).map((port) => port.name);
	const counters = ["i", "j", "k"].filter((name) => !header.ports.some((port) => port.name === name));
	const subset: HarnessSubset = { drive, checks: outputs.map((port) => `check_${port.name}`), outputs: outputs.map((port) => port.name), counters, harness: [clock, ...(reset ? [reset] : [])], limit };
	const watchdog = 200000;
	const lines = [
		"`timescale 1ns/1ps",
		`// Generated by Agent Bench for ${header.name}. The harness owns everything outside the CHECKS section; a bench writer fills that section with tb_checks.`,
		`// harness subset: drive ${drive.join(" ")}; check ${subset.outputs.join(" ")}; counters ${counters.join(" ")}; harness ${subset.harness.join(" ")}; limit ${limit}`,
		"module ab_reproducer_tb;",
		...frame.localparams.map((line) => `\t${line}`),
		...frame.declarations.map((line) => `\t${line}`),
		"\tinteger cycle = 0, checks = 0;",
		...(counters.length ? [`\tinteger ${counters.join(", ")};`] : []),
		"",
		`\tinitial ${clock} = 0;`,
		`\talways #5 ${clock} = ~${clock};`,
		`\talways @(posedge ${clock}) cycle = cycle + 1;`,
		"",
		...frame.instance.map((line) => `\t${line}`),
		"",
		"\t// One clock: inputs change after the falling edge, the design samples them at the rising edge, and checks after",
		"\t// tick see its updated outputs.",
		"\ttask tick;",
		"\t\tbegin",
		`\t\t\t@(negedge ${clock});`,
		"\t\tend",
		"\tendtask",
		"",
	];
	for (const port of outputs) {
		lines.push(
			`\ttask check_${port.name};`,
			`\t\tinput ${[port.signed ? "signed" : "", port.range].filter(Boolean).join(" ")}${port.signed || port.range ? " " : ""}expected;`,
			"\t\tbegin",
			"\t\t\tchecks = checks + 1;",
			`\t\t\tif (${port.name} !== expected) $fatal(1, "FAIL: ${port.name} cycle %0d: ${port.name} expected %0h observed %0h", cycle, expected, ${port.name});`,
			"\t\tend",
			"\tendtask",
			"",
		);
	}
	lines.push("\tinitial begin");
	for (const name of drive) lines.push(`\t\t${name} = 0;`);
	if (reset) lines.push(`\t\t${reset} = ${frame.activeLow ? 0 : 1};`, "\t\trepeat (3) tick;", `\t\t${reset} = ${frame.activeLow ? 1 : 0};`);
	lines.push("\t\ttick;", "", "\t\t// ---- CHECKS BEGIN ----", "\t\t// ---- CHECKS END ----", "",
		"\t\tif (checks == 0) $fatal(1, \"INCONCLUSIVE: no checks ran\");",
		"\t\t$display(\"PASS: %0d checks\", checks);",
		"\t\t$finish;",
		"\tend",
		"",
		"\tinitial begin",
		`\t\t#${watchdog * 10};`,
		`\t\t$fatal(1, "INCONCLUSIVE: watchdog: the checks did not finish within ${watchdog} cycles");`,
		"\tend",
		"endmodule",
		"");
	return { ok: true, text: lines.join("\n"), subset };
}

/** REL3-A6 S2: why the statements break the declared subset, or undefined when they keep to it. */
export function checkHarnessStatements(body: string, subset: HarnessSubset): string | undefined {
	const code = body.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/\/\/[^\n]*/g, " ");
	const allowed = `Allowed: assignments to ${subset.drive.join(", ") || "(no inputs)"}; tick; repeat (N) and for loops over ${subset.counters.join(", ")} with N up to ${subset.limit}; if/else; begin/end; and ${subset.checks.map((name) => `${name}(expected)`).join(", ")}.`;
	if (/CHECKS/.test(body)) return `The statements may not contain the CHECKS markers. ${allowed}`;
	const symbol = /[`$#@"\\]/.exec(code);
	if (symbol) return `"${symbol[0]}" is not allowed: no delays, edge waits, system tasks, strings or macros; the harness owns timing and reporting. ${allowed}`;
	if (code.split("\n").length > 400) return "The section is limited to 400 lines.";
	for (const m of code.matchAll(/\brepeat\s*\(([^)]*)\)/g)) {
		const count = /^\s*(\d+)\s*$/.exec(m[1]!);
		if (!count || Number(count[1]) > subset.limit) return `repeat needs a literal count up to ${subset.limit}, not "${m[1]!.trim()}".`;
	}
	for (const m of code.matchAll(/\bfor\s*\(([^;)]*);([^;)]*);([^)]*)\)/g)) {
		const init = /^\s*([A-Za-z_]\w*)\s*=\s*(\d+)\s*$/.exec(m[1]!);
		const test = /^\s*([A-Za-z_]\w*)\s*(<=?)\s*(\d+)\s*$/.exec(m[2]!);
		const step = /^\s*([A-Za-z_]\w*)\s*(?:=\s*([A-Za-z_]\w*)\s*\+\s*1|\+\+|\+=\s*1)\s*$/.exec(m[3]!);
		const counter = init?.[1];
		if (!init || !test || !step || !subset.counters.includes(counter!) || test[1] !== counter || step[1] !== counter || (step[2] !== undefined && step[2] !== counter)) {
			return `Write loops as for (i = A; i < B; i = i + 1) with a counter from ${subset.counters.join(", ")} and literal bounds.`;
		}
		if (Number(test[3]) + (test[2] === "<=" ? 1 : 0) - Number(init[2]) > subset.limit) return `A loop may run at most ${subset.limit} times.`;
	}
	if (/\bfor\s*\(/.test(code.replace(/\bfor\s*\(([^;)]*);([^;)]*);([^)]*)\)/g, ""))) return "Write loops as for (i = A; i < B; i = i + 1).";
	// Names: literals first, so their digits and radix letters are not read as names.
	const names = code.replace(/\b\d*'[sS]?[bBoOdDhH][0-9a-fA-F_xXzZ?]+|'[01xXzZ]\b|\b\d[\d_]*(?:\.\d+)?\b/g, " ");
	const keywords = new Set(["begin", "end", "repeat", "for", "if", "else", "tick"]);
	const declarations = new Set(["integer", "reg", "logic", "wire", "int", "bit", "byte", "genvar", "shortint", "longint", "real", "var", "parameter", "localparam"]);
	for (const [name] of names.matchAll(/\b[A-Za-z_][A-Za-z0-9_]*\b/g)) {
		if (keywords.has(name) || subset.drive.includes(name) || subset.counters.includes(name) || subset.checks.includes(name)) continue;
		if (declarations.has(name)) return `Declarations are not allowed ("${name}"); use the counters ${subset.counters.join(", ")}. ${allowed}`;
		if (subset.harness.includes(name)) return `${name} is driven by the harness; do not assign or read it. ${allowed}`;
		if (subset.outputs.includes(name)) return `Read ${name} only through check_${name}(expected): the harness compares the design's own value. ${allowed}`;
		return `"${name}" is not allowed here. ${allowed}`;
	}
	const flat = code.replace(/\bfor\s*\([^)]*\)/g, "for ()");
	for (const m of flat.matchAll(/(?:^|;|\bbegin\b|\belse\b|\))\s*([A-Za-z_]\w*)\s*(?:\[[^\]]*\])?\s*(<=|=)(?!=)/g)) {
		if (m[2] === "<=") return `Use blocking assignments (${m[1]} = value); the harness times them. ${allowed}`;
		if (!subset.drive.includes(m[1]!) && !subset.counters.includes(m[1]!)) return `Only ${[...subset.drive, ...subset.counters].join(", ")} may be assigned, not ${m[1]}.`;
	}
	if (!/\bcheck_\w+\s*\(/.test(code)) return `Write at least one check: ${subset.checks.map((name) => `${name}(expected)`).join(", ")}.`;
	return undefined;
}

/**
 * RFSoC board t03: the ports a tb_skeleton bench drives and checks, and statements to start its CHECKS section from, read from
 * the bench itself. Empty when the bench declares no input or no output.
 */
export function sectionGuide(bench: string): string {
	const head = bench.split(/^\s*task\b/m)[0] ?? bench;
	const clock = /always\s*#\s*[\d.]+\s*([A-Za-z_]\w*)\s*=\s*~/.exec(head)?.[1];
	const declared = (kind: string) => [...head.matchAll(new RegExp(`^\\s*${kind}\\s+(?:signed\\s+)?(\\[[^\\]]*\\]\\s*)?([A-Za-z_][\\w$]*)\\s*;`, "gm"))].map((m) => ({ name: m[2]!, vector: Boolean(m[1]) }));
	const inputs = declared("reg").filter((port) => port.name !== clock);
	const outputs = declared("wire");
	if (!inputs.length || !outputs.length) return "";
	const reset = /repeat\s*\(\s*(\d+)\s*\)\s*tick;\s*\n\s*([A-Za-z_]\w*)\s*=/.exec(bench);
	const driven = inputs.filter((port) => port.name !== reset?.[2]);
	const names = driven.map((port) => port.name).join(", ");
	const drive = reset ? `${names ? `${names}, and ` : ""}${reset[2]}, which the bench releases after ${reset[1]} clocks` : names;
	const value = (port: { vector: boolean }) => (port.vector ? 5 : 1);
	const stimulus = `\t${driven.map((port) => `${port.name} = ${value(port)}; `).join("")}tick;`;
	const checks = outputs.slice(0, 3).map((port) => `\tcheck_hex("${port.name}", ${port.name}, ${value(port)});`);
	return [`Inputs to drive: ${drive}. Outputs to check: ${outputs.map((port) => port.name).join(", ")}. Write 4 to 10 such steps, each a different case (for example reset, holding, loading), not a count through values. A step looks like this; use your own values, and give each check the value the design should have then:`, stimulus, ...checks].join("\n");
}
