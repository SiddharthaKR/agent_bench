import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { ToolContext, ToolSpec } from "../types.ts";
import { benchFrame, benchHeaders, DUMP_SCRIPT_BODY, DUMP_SCRIPT_NAME, sectionGuide } from "../tbgen.ts";
import { noteWritten, resolveInWorkspace } from "./paths.ts";
import { protectedRefusal } from "./edit_policy.ts";

export type TbSkeletonPlan = { ok: false; text: string } | { ok: true; rel: string; abs: string; content: string; helper?: { rel: string; abs: string; content: string }; text: string };

/** Works out the bench and its helper script without writing them. The session previews and checkpoints these paths; the tool then writes the same result. */
export async function planTbSkeleton(args: Record<string, unknown>, ctx: ToolContext): Promise<TbSkeletonPlan> {
	const design = resolveInWorkspace(ctx.workspace, String(args.file ?? args.design ?? ""));
	const named = args.file !== undefined || args.out !== undefined;
	const target = resolveInWorkspace(ctx.workspace, String(args.out ?? args.path ?? (args.module ? "tb_" + args.module + ".sv" : "")));
	if (!design.ok) return { ok: false as const, text: design.text };
	if (!target.ok) return { ok: false as const, text: target.text };
	const refusal = protectedRefusal("write_file", { path: target.rel }, ctx) ?? protectedRefusal("write_file", { path: path.join(path.dirname(target.rel), "dump_vcd.tcl") }, ctx);
	if (refusal) return { ok: false as const, text: refusal };
	try {
		try {
			await fs.lstat(target.abs);
			return { ok: false as const, text: await existsText(target.rel, target.abs) };
		} catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
		const modules = benchHeaders(await fs.readFile(design.abs, "utf8"));
		const header = args.module ? modules?.find(module => module.name === args.module) : modules?.length === 1 ? modules[0] : undefined;
		if (!header) {
			// IL2: a named module whose header cannot be read, or that is not there, is said as such; asking for the name again does not help.
			const ja = ctx.ja === true;
			const text = !args.module ? "Could not select a readable module header. Give module when the design has several modules."
				: !modules ? (ja ? `${design.rel} のモジュール ${String(args.module)} のポート一覧を読めなかったため、テストベンチは書いていません。ヘッダーを確認するか、テストベンチを手で書いてください。` : `Could not read the port list of module ${String(args.module)} in ${design.rel}, so no bench was written. Check its header, or write the bench by hand.`)
				: (ja ? `${design.rel} に ${String(args.module)} というモジュールはありません。あるモジュール: ${modules.map((m) => m.name).join(", ")}。` : `${design.rel} has no module named ${String(args.module)}. Modules there: ${modules.map((m) => m.name).join(", ")}.`);
			return { ok: false as const, text };
		}
		if (!named && header.name === "tb") return { ok: false as const, text: "The design module is named tb; use a different design module name." };
		const overrides = parameterOverrides(args.parameters, header);
		if (typeof overrides === "string") return { ok: false as const, text: overrides };
		const frame = benchFrame(header, overrides);
		const set = Object.entries(overrides).map(([name, value]) => `${name} = ${value}`).join(", ");
		const { inputs, clock, reset } = frame;
		const low = frame.activeLow;
		const bench = named ? "tb_" + header.name : "tb";
		const lines = ["`timescale 1ns/1ps", "module " + bench + ";", "\tinitial begin", '\t\t$dumpfile("dump.vcd");', "\t\t$dumpvars(0, " + bench + ");", "\tend", "\t// TODO: add stimulus and checks below."];
		for (const line of [...frame.localparams, ...frame.declarations]) lines.push(`\t${line}`);
		lines.push("\tinteger errs, checks;", "");
		if (clock) lines.push(`\tinitial ${clock.name} = 0;`, `\talways #5 ${clock.name} = ~${clock.name};`, "");
		for (const line of frame.instance) lines.push(`\t${line}`);
		lines.push("", "\ttask tick;", "\t\tbegin", clock ? `\t\t\t@(negedge ${clock.name});` : "\t\t\t#10;", "\t\tend", "\tendtask", "");
		for (const [name, signed, format] of [["check", " signed", "d"], ["check_hex", "", "h"]]) {
			lines.push(`\ttask ${name};`, "\t\tinput [255:0] name;", `\t\tinput${signed} [63:0] got, wanted;`, "\t\tbegin", "\t\t\tchecks = checks + 1;", "\t\t\tif (got === wanted) $display(\"PASS %0s\", name);", "\t\t\telse begin", "\t\t\t\terrs = errs + 1;", `\t\t\t\t$display("FAIL %0s got %0${format} wanted %0${format}", name, got, wanted);`, "\t\t\tend", "\t\tend", "\tendtask", "");
		}
		lines.push("\tinitial begin", "\t\terrs = 0;", "\t\tchecks = 0;");
		for (const port of inputs) if (port !== clock) lines.push(`\t\t${port.name} = ${port === reset && !low ? 1 : 0};`);
		if (reset) lines.push("\t\trepeat (3) tick;", `\t\t${reset.name} = ${low ? 1 : 0};`);
		lines.push("", "\t\t// ---- CHECKS BEGIN: write stimulus and checks only between these two lines ----");
		const start = lines.length + 1;
		const input = inputs.find(port => port !== clock && port !== reset);
		const output = header.ports.find(port => port.direction === "output");
		if (input && output) {
			const range = /^\[\s*(\d+)\s*:\s*(\d+)\s*\]$/.exec(input.range);
			const value = range && input.signed ? `${Math.abs(Number(range[1]) - Number(range[2])) + 1}'sd100` : "100";
			lines.push(`\t\t// example: ${input.name} = ${value}; tick; tick; check("positive", ${output.name}, 100);`);
		} else lines.push("\t\t// Add stimulus and calls to check or check_hex here.");
		const end = lines.length;
		lines.push("\t\t// ---- CHECKS END ----", "", "\t\tif (checks == 0) $display(\"FAIL no checks ran\");", "\t\tif (errs == 0 && checks > 0) $display(\"ALL TESTS PASSED\");", "\t\telse $display(\"%0d TESTS FAILED\", errs);", "\t\t$finish;", "\tend", "", "\tinitial begin", "\t\t#2000000;", "\t\t$display(\"FAIL timeout\");", "\t\t$finish;", "\tend", "endmodule", "");
		const helperRel = path.join(path.dirname(target.rel), DUMP_SCRIPT_NAME).replace(/\\/g, "/");
		const helperAbs = path.join(path.dirname(target.abs), DUMP_SCRIPT_NAME);
		const helperExists = await fs.lstat(helperAbs).then(() => true, () => false);
		const guide = sectionGuide(lines.join("\n"));
		const text = `Created ${target.rel}${set ? `, with ${set} on the design instance` : ""}. Now add stimulus and checks with tb_checks (it fills the section at lines ${start}-${end}). Helpers: tick; waits one clock, check(\"name\", got, wanted); compares signed values, check_hex(\"name\", got, wanted); compares bus values.${guide ? `\n${guide}` : ""}`;
		return { ok: true as const, rel: target.rel, abs: target.abs, content: lines.join("\n"), helper: helperExists ? undefined : { rel: helperRel, abs: helperAbs, content: DUMP_SCRIPT_BODY }, text };
	} catch (error) {
		return { ok: false as const, text: `Could not create ${target.rel}: ${(error as Error).message}` };
	}
}

/**
 * RFSoC board t05 c7880aa4-s1: parameter values for the design instance, "NAME=value" separated by commas or spaces. Only
 * names the module declares, and only plain constant expressions, so the value cannot end the instance early.
 */
function parameterOverrides(raw: unknown, header: { name: string; parameters: readonly string[] }): Record<string, string> | string {
	if (raw === undefined || String(raw).trim() === "") return {};
	const declared = header.parameters.map((value) => /([a-zA-Z_][\w$]*)\s*=/.exec(value)?.[1] ?? "").filter(Boolean);
	const out: Record<string, string> = {};
	for (const pair of String(raw).split(/[,;\n]+/).map((part) => part.trim()).filter(Boolean)) {
		const m = /^([a-zA-Z_][\w$]*)\s*=\s*(.+)$/.exec(pair);
		if (!m || !constantExpression(m[2]!.trim(), declared)) return `parameters takes NAME=value pairs whose values are numbers, sized literals such as 4'd8, or this module's parameter names, joined by + - * / and brackets, such as ${declared[0] ?? "WIDTH"}=8; "${pair}" is not one. Nothing was created.`;
		if (!declared.includes(m[1]!)) return `${header.name} declares no parameter ${m[1]}; ${declared.length ? `its parameters are ${declared.join(", ")}` : "it has no parameters"}. Nothing was created.`;
		if (Object.hasOwn(out, m[1]!)) return `parameters gives ${m[1]} twice. Nothing was created.`;
		out[m[1]!] = m[2]!.trim();
	}
	return out;
}

/**
 * Codex CR-17: a value is only numbers, sized literals, the module's own parameter names, + - * / % and balanced brackets.
 * No comment marker or other name can reach the instance line.
 */
function constantExpression(value: string, declared: readonly string[]): boolean {
	if (/\/\/|\/\*/.test(value)) return false;
	let depth = 0;
	for (const token of value.match(/\d*'[sS]?[bodhBODH]\s*[0-9a-fA-F_xzXZ]+|\d[\d_]*|[a-zA-Z_][\w$]*|\S/g) ?? []) {
		if (token === "(") depth++;
		else if (token === ")") { if (--depth < 0) return false; }
		else if (/^[a-zA-Z_]/.test(token)) { if (!declared.includes(token)) return false; }
		else if (!/^(?:\d|')/.test(token) && !/^[+\-*/%]$/.test(token)) return false;
	}
	return depth === 0;
}

/** The reply for a bench path that exists: nothing is changed, and a free path is named for another bench. */
async function existsText(rel: string, abs: string): Promise<string> {
	const ext = path.extname(rel);
	let n = 2;
	while (n < 20 && await fs.lstat(abs.slice(0, abs.length - ext.length) + `_${n}${ext}`).then(() => true, () => false)) n++;
	return `${rel} already exists, so nothing was created. For another bench (for example other parameter values), give a new path such as ${rel.slice(0, rel.length - ext.length)}_${n}${ext}; to change this one, use tb_checks or edit_text.`;
}

export const tbSkeleton: ToolSpec = {
	name: "tb_skeleton",
	summary: "Create a Verilog testbench with clock, reset and check helpers.",
	args: [
		{ name: "design", type: "string", required: false, help: "design file to read" },
		{ name: "path", type: "string", required: false, help: "new testbench file to create" },
		{ name: "file", type: "string", required: false, help: "module source for a named waveform bench" },
		{ name: "out", type: "string", required: false, help: "output file, defaults to tb_<module>.sv" },
		{ name: "module", type: "string", required: false, help: "module name when the design has several modules" },
		{ name: "parameters", type: "string", required: false, help: "parameter values for the design instance, e.g. WIDTH=8, DEPTH=16" },
	],
	async run(args, ctx) {
		const plan = await planTbSkeleton(args, ctx);
		if (!plan.ok) return { ok: false, text: plan.text };
		try {
			await fs.mkdir(path.dirname(plan.abs), { recursive: true });
			await fs.writeFile(plan.abs, plan.content, { encoding: "utf8", flag: "wx" });
			noteWritten(ctx, plan.rel);
			if (plan.helper) await fs.writeFile(plan.helper.abs, plan.helper.content, { flag: "wx" }).catch((error) => { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; });
			return { ok: true, text: plan.text };
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "EEXIST") return { ok: false, text: await existsText(plan.rel, plan.abs) };
			return { ok: false, text: `Could not create ${plan.rel}: ${(error as Error).message}` };
		}
	},
};
