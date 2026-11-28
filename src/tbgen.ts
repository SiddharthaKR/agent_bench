import { writeFile } from "node:fs/promises";
import path from "node:path";

import { parseVerilogPorts } from "./repo-map.ts";
import { designHeaders } from "./tools/interface.ts";

export function benchHeaders(source: string) {
	// Convert old-style port lists using their body declarations before parsing widths.
	const ansi = designHeaders(source);
	if (ansi) return ansi;
	const clean = source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, " ");
	const expanded = clean.replace(/(\bmodule\s+[\w$]+\s*)\(([\w$,\s]+)\)\s*;([\s\S]*?)\bendmodule\b/g,
		(original: string, prefix: string, list: string, body: string) => {
			if (/\b(input|output|inout)\b/.test(list)) return original;
			const ports = parseVerilogPorts(list);
			const declared = new Map<string, string>();
			for (const m of body.matchAll(/\b(input|output|inout)\s+([^;]+);/g)) {
				const decl = designHeaders("module ports(" + m[1] + " " + m[2] + "); endmodule")?.[0];
				for (const p of decl?.ports ?? []) declared.set(p.name, [p.direction, p.signed ? "signed" : "", p.range, p.name].filter(Boolean).join(" "));
			}
			if (!ports.every(p => declared.has(p))) return original;
			return prefix + "(" + ports.map(p => declared.get(p)).join(",") + ");" + body + "endmodule";
		});
	return designHeaders(expanded);
}
export async function writeDumpScript(testbench: string) {
	try {
		await writeFile(path.join(path.dirname(testbench), "dump_vcd.tcl"), "open_vcd dump.vcd\nlog_vcd [get_objects -r /*]\nrun all\nclose_vcd\n", { flag: "wx" });
	} catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e; }
}

