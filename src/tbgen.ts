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
