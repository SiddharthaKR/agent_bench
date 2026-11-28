// Implements the regmap_generate agent tool: writes SV, C header, PYNQ Python driver, and Markdown table.
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { protectedRefusal } from "../tools/edit_policy.ts";
import { resolveInWorkspace } from "../tools/paths.ts";
import type { ToolSpec } from "../types.ts";
import { resolveProjectFile } from "../wave/vcd.ts";
import { parseSpec, type Field, type Spec } from "./parser.ts";
import { generateAxiLiteSlave } from "./slave.ts";

function fieldMask(field: Field): bigint {
	return ((1n << BigInt(field.hi - field.lo + 1)) - 1n) << BigInt(field.lo);
}

function buildCHeader(spec: Spec): string {
	const prefix = spec.name.toUpperCase();
	const lines = [
		"#pragma once",
		"#include <stdint.h>",
		`#define ${prefix}_BASE 0x${spec.base.toString(16)}u`,
		"",
	];

	for (const reg of spec.registers) {
		const regConst = `${prefix}_${reg.name.toUpperCase()}`;
		const offsetHex = "0x" + reg.offset.toString(16);
		lines.push(`#define ${regConst}_OFFSET ${offsetHex}u`);

		for (const field of reg.fields) {
			const maskHex = "0x" + fieldMask(field).toString(16);
			const fieldConst = `${regConst}_${field.name.toUpperCase()}`;
			lines.push(
				`#define ${fieldConst}_SHIFT ${field.lo}`,
				`#define ${fieldConst}_MASK UINT${spec.width}_C(${maskHex})`,
			);
		}
		lines.push("");
	}
	return lines.join("\n");
}

function buildPythonDriver(spec: Spec): string {
	const spanBytes = Math.max(...spec.registers.map(reg => reg.offset)) + spec.width / 8;
	const lines = [
		`class ${spec.name}Regs:`,
		`    def __init__(self, base=0x${spec.base.toString(16)}):`,
		"        from pynq import MMIO",
		`        self.mmio = MMIO(base, ${spanBytes})`,
	];

	for (const reg of spec.registers) {
		const offsetHex = "0x" + reg.offset.toString(16);
		const readFn = "read_" + reg.name;
		const writeFn = "write_" + reg.name;

		if (reg.access !== "wo") {
			lines.push("", `    def ${readFn}(self):`, `        return self.mmio.read(${offsetHex}, ${spec.width / 8})`);
		}
		if (reg.access !== "ro") {
			const payload = spec.width === 32 ? "value" : "int(value).to_bytes(8, 'little')";
			lines.push("", `    def ${writeFn}(self, value):`, `        self.mmio.write(${offsetHex}, ${payload})`);
		}

		for (const field of reg.fields) {
			const maskHex = "0x" + fieldMask(field).toString(16);
			const prop = `${reg.name}_${field.name}`;
			const fieldLimit = 1n << BigInt(field.hi - field.lo + 1);
			const rwmPrefix = reg.access === "rw" ? `(self.${readFn}() & ~${maskHex}) | ` : "";

			if (reg.access === "wo") {
				lines.push("", `    ${prop} = property()`);
			} else {
				lines.push("", "    @property", `    def ${prop}(self):`, `        return (self.${readFn}() & ${maskHex}) >> ${field.lo}`);
			}
			if (reg.access !== "ro") {
				lines.push(
					"",
					`    @${prop}.setter`,
					`    def ${prop}(self, value):`,
					`        if not 0 <= value < ${fieldLimit}:`,
					"            raise ValueError('Field value out of range')",
					`        self.${writeFn}(${rwmPrefix}(value << ${field.lo}))`,
				);
			}
		}
	}
	return lines.join("\n") + "\n";
}

function buildMarkdownTable(spec: Spec): string {
	const lines = [
		`# ${spec.name}`,
		"",
		`Base 0x${spec.base.toString(16)}, ${spec.width}-bit registers.`,
		"",
		"| Offset | Register | Access | Field | Bits | Reset | Description |",
		"|---|---|---|---|---|---|---|",
	];

	for (const reg of spec.registers) {
		const offsetHex = "0x" + reg.offset.toString(16);
		for (const field of reg.fields) {
			const bits = field.hi === field.lo ? String(field.lo) : `${field.hi}:${field.lo}`;
			const doc = field.doc.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
			lines.push(`| ${[offsetHex, reg.name, reg.access, field.name, bits, String(field.reset), doc].join(" | ")} |`);
		}
	}
	return lines.join("\n") + "\n";
}

function buildOutputs(spec: Spec): Map<string, string> {
	const stem = spec.name + "_regs";
	return new Map([
		[stem + ".sv", generateAxiLiteSlave(spec)],
		[stem + ".h", buildCHeader(spec)],
		[stem + ".py", buildPythonDriver(spec)],
		[stem + ".md", buildMarkdownTable(spec)],
	]);
}

async function ensureOutputDirs(workspace: string, relDir: string): Promise<void> {
	let current = workspace;
	for (const segment of relDir.split("/")) {
		current = path.join(current, segment);
		try {
			await mkdir(current);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
		}
		// Re-check each created directory segment against symlinks escaping the workspace.
		await resolveProjectFile(workspace, path.relative(workspace, current) || ".");
	}
}

export const regmapTool: ToolSpec = {
	name: "regmap_generate",
	summary: "Generate an AXI4-Lite register block, C header, PYNQ driver and register table.",
	args: [
		{ name: "spec", type: "string", required: true, help: "register map YAML path" },
		{ name: "out_dir", type: "string", required: false, help: "output folder (default regmap_out)" },
	],
	async run(args, ctx) {
		const created: string[] = [];
		try {
			const specPath = await resolveProjectFile(ctx.workspace, String(args.spec ?? ""));
			const spec = parseSpec(await readFile(specPath, "utf8"));
			const out = resolveInWorkspace(ctx.workspace, String(args.out_dir ?? "regmap_out"));
			if (!out.ok) throw Error(out.text);

			const files = buildOutputs(spec);
			for (const name of files.keys()) {
				const refusal = protectedRefusal("write_file", { path: path.join(out.rel, name) }, ctx);
				if (refusal) throw Error(refusal);
			}

			await ensureOutputDirs(ctx.workspace, out.rel);
			for (const [name, content] of files) {
				const target = path.join(out.abs, name);
				await writeFile(target, content, { flag: "wx" });
				created.push(target);
			}
			return { ok: true, text: "Created " + [...files.keys()].map(name => path.posix.join(out.rel, name)).join(", ") };
		} catch (error) {
			await Promise.all(created.map(file => unlink(file)));
			return { ok: false, text: (error as Error).message };
		}
	},
};
