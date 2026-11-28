import { mkdir, readFile, writeFile, unlink } from "node:fs/promises";
import path from "node:path";
import type { ToolSpec } from "../types.ts";
import { resolveInWorkspace } from "../tools/paths.ts";
import { protectedRefusal } from "../tools/edit_policy.ts";
import { projectFile } from "../wave/vcd.ts";
import { parseSpec, type Spec } from "./parser.ts";
import { slave } from "./slave.ts";

function outputs(spec: Spec) {
	const prefix = spec.name.toUpperCase(), stem = spec.name + "_regs";
	const h = ["#pragma once", "#include <stdint.h>", "#define " + prefix + "_BASE 0x" + spec.base.toString(16) + "u", ""];
	const py = ["class " + spec.name + "Regs:", "    def __init__(self, base=0x" + spec.base.toString(16) + "):",
		"        from pynq import MMIO", "        self.mmio = MMIO(base, " + (Math.max(...spec.registers.map(r => r.offset)) + spec.width / 8) + ")"];
	const md = ["# " + spec.name, "", "Base 0x" + spec.base.toString(16) + ", " + spec.width + "-bit registers.", "", "| Offset | Register | Access | Field | Bits | Reset | Description |", "|---|---|---|---|---|---|---|"];
	for (const r of spec.registers) {
		const n = prefix + "_" + r.name.toUpperCase(), off = "0x" + r.offset.toString(16);
		h.push("#define " + n + "_OFFSET " + off + "u");
		const read = "read_" + r.name, write = "write_" + r.name;
		if (r.access !== "wo") py.push("", "    def " + read + "(self):", "        return self.mmio.read(" + off + ", " + spec.width / 8 + ")");
		if (r.access !== "ro") py.push("", "    def " + write + "(self, value):", "        self.mmio.write(" + off + ", " + (spec.width === 32 ? "value" : "int(value).to_bytes(8, 'little')") + ")");
		for (const f of r.fields) {
			const mask = ((1n << BigInt(f.hi - f.lo + 1)) - 1n) << BigInt(f.lo), hex = "0x" + mask.toString(16);
			const field = r.name + "_" + f.name, k = n + "_" + f.name.toUpperCase();
			h.push("#define " + k + "_SHIFT " + f.lo, "#define " + k + "_MASK UINT" + spec.width + "_C(" + hex + ")");
			const bits = f.hi === f.lo ? String(f.lo) : f.hi + ":" + f.lo;
			md.push("| " + [off, r.name, r.access, f.name, bits, String(f.reset), f.doc.replace(/\|/g, "\\|").replace(/\r?\n/g, " ")].join(" | ") + " |");
			if (r.access === "wo") py.push("", "    " + field + " = property()");
			else py.push("", "    @property", "    def " + field + "(self):", "        return (self." + read + "() & " + hex + ") >> " + f.lo);
			if (r.access !== "ro") py.push("", "    @" + field + ".setter", "    def " + field + "(self, value):",
				"        if not 0 <= value < " + (1n << BigInt(f.hi - f.lo + 1)) + ":", "            raise ValueError('Field value out of range')",
				"        self." + write + "(" + (r.access === "rw" ? "(self." + read + "() & ~" + hex + ") | " : "") + "(value << " + f.lo + "))");
		}
		h.push("");
	}
	return new Map([[stem + ".sv", slave(spec)], [stem + ".h", h.join("\n")], [stem + ".py", py.join("\n") + "\n"], [stem + ".md", md.join("\n") + "\n"]]);
}
export const regmapTool: ToolSpec = {
	name: "regmap_generate", summary: "Generate an AXI4-Lite register block, C header, PYNQ driver and register table.",
	args: [{ name: "spec", type: "string", required: true, help: "register map YAML path" }, { name: "out_dir", type: "string", required: false, help: "output folder (default regmap_out)" }],
	async run(args, ctx) {
		const created: string[] = [];
		try {
			const spec = parseSpec(await readFile(await projectFile(ctx.workspace, String(args.spec ?? "")), "utf8"));
			const out = resolveInWorkspace(ctx.workspace, String(args.out_dir ?? "regmap_out"));
			if (!out.ok) throw Error(out.text);
			const files = outputs(spec);
			for (const name of files.keys()) {
				const refusal = protectedRefusal("write_file", { path: path.join(out.rel, name) }, ctx);
				if (refusal) throw Error(refusal);
			}
			let dir = ctx.workspace;
			for (const part of out.rel.split("/")) {
				dir = path.join(dir, part);
				try { await mkdir(dir); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e; }
				await projectFile(ctx.workspace, path.relative(ctx.workspace, dir) || ".");
			}
			for (const [name, content] of files) {
				const target = path.join(out.abs, name);
				await writeFile(target, content, { flag: "wx" }); created.push(target);
			}
			return { ok: true, text: "Created " + [...files.keys()].map(n => path.posix.join(out.rel, n)).join(", ") };
		} catch (e) {
			await Promise.all(created.map(file => unlink(file)));
			return { ok: false, text: (e as Error).message };
		}
	},
};

