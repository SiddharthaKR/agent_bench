// RV5 replay, read-only for the traces and the original project: rebuild each run's files (the original project plus the
// run's recorded successful file edits, in order, with today's tools in a temporary copy) and run every recorded run_sim
// call again with Icarus. Reports where the width facts fire, against the recorded outcome, and whether the simulated
// binary_latch_counter still has the narrow counter at LATCH_VALUE 8 or 16 (read here from the compiled file, separately
// from src/tools/sim_widths.ts).
// Usage: npx tsx scripts/replay-sim-widths.ts <h0-dir> <original-project> [--labels a,b] [--iverilog <bin dir>] [--show]
//        npx tsx scripts/replay-sim-widths.ts --corpus <dir> [--iverilog <bin dir>]
//   --corpus: compile each folder's Verilog/SystemVerilog together at default parameters (each file alone when the folder
//   does not compile) and list every fact; folders named checks or reference-checker (graders) are skipped.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseJsonl, finalSteps } from "../src/scorecard.ts";
import { parseReply } from "../src/protocol.ts";
import { checkCall } from "../src/model.ts";
import { ALL_TOOLS, realExec } from "../src/tools/index.ts";
import { OUT_PATH } from "../src/tools/compile.ts";
import { spawnSync } from "node:child_process";
import { widthFacts } from "../src/tools/sim_widths.ts";
import { editTexts, planEditText } from "../src/tools/edit_text.ts";
import type { ToolContext, ToolSpec } from "../src/types.ts";

const FILE_TOOLS = new Set(["write_file", "replace_lines", "edit_text", "tb_checks", "tb_skeleton"]);
const tool = (name: string) => ALL_TOOLS.find((t) => t.name === name) as ToolSpec;
type Args = Record<string, string | number>;
const FACT = /can never be true|is always true|can never pass/;

export type SimReplay = { label: string; file: string; index: number; recorded: "failed" | "passed" | "other"; now: "failed" | "passed" | "other"; facts: string[]; narrow?: string; text: string };

/**
 * A recorded successful edit that today's tool refuses (a guard added since the run): apply it as it was applied then,
 * so the files match what the model had. write_file writes its text, replace_lines splices its lines, edit_text replaces
 * its one match. Returns false when it cannot be applied either way.
 */
function applyRaw(work: string, name: string, args: Args): boolean {
	const abs = path.join(work, String(args.path ?? ""));
	const content = String(args.content ?? "");
	if (name === "write_file") { fs.mkdirSync(path.dirname(abs), { recursive: true }); fs.writeFileSync(abs, content.endsWith("\n") ? content : `${content}\n`); return true; }
	if (!fs.existsSync(abs)) return false;
	const before = fs.readFileSync(abs, "utf8").replace(/\r\n?/g, "\n");
	if (name === "replace_lines") {
		const lines = before.replace(/\n$/, "").split("\n");
		const from = Number(args.from), to = Number(args.to);
		if (!(from >= 1 && to >= from - 1 && from <= lines.length + 1)) return false;
		lines.splice(from - 1, Math.max(0, Math.min(to, lines.length) - from + 1), ...content.replace(/\n$/, "").split("\n"));
		fs.writeFileSync(abs, `${lines.join("\n")}\n`);
		return true;
	}
	if (name === "edit_text") {
		const texts = editTexts(args, before);
		const plan = texts.ok ? planEditText(before, texts.oldText, texts.newText, false, String(args.path)) : undefined;
		if (!plan?.ok) return false;
		fs.writeFileSync(abs, plan.after);
		return true;
	}
	return false;
}

function argsOf(call: string, name: string): Args | undefined {
	const parsed = parseReply(call);
	if (parsed.kind !== "call" || parsed.call.name !== name) return undefined;
	const checked = checkCall(parsed.call, [tool(name)]);
	return checked.ok ? { ...checked.args } as Args : undefined;
}
const outcome = (text: string): SimReplay["recorded"] => /^Simulation (failed|timed out)/.test(text) ? "failed" : /^Simulation passed/.test(text) ? "passed" : "other";

/** binary_latch_counter instances whose counter cannot reach LATCH_VALUE 8 or 16, from the compiled file. */
function narrowCounter(compiled: string): string | undefined {
	const found: string[] = [];
	let type = "";
	let limit: bigint | undefined;
	let width: number | undefined;
	const close = () => { if (type === "binary_latch_counter" && limit !== undefined && width !== undefined && (limit === 8n || limit === 16n) && (1n << BigInt(width)) - 1n < limit) found.push(`LATCH_VALUE=${limit} counter ${width} bits`); };
	for (const line of compiled.replace(/\r\n?/g, "\n").split("\n")) {
		const scope = /^S_\w+ \.scope (\w+), "[^"]*" "([^"]*)"/.exec(line);
		if (scope || /^\s+\.scope S_/.test(line)) { close(); type = scope?.[1] === "module" ? scope[2]! : ""; limit = undefined; width = undefined; continue; }
		const p = /^\S+ \.param\/l "LATCH_VALUE" .*C4<([01]+)>/.exec(line);
		if (p) limit = BigInt(`0b${p[1]}`);
		const v = /^\S+ \.var "counter", (\d+) (\d+);/.exec(line);
		if (v) width = Math.abs(Number(v[1]) - Number(v[2])) + 1;
	}
	close();
	return found.length ? found.join(", ") : undefined;
}

export async function replay(h0: string, original: string, labels: string[], iverilog?: string): Promise<{ sims: SimReplay[]; unapplied: string[] }> {
	if (iverilog) process.env.PATH = `${iverilog}${path.delimiter}${process.env.PATH ?? ""}`;
	const sims: SimReplay[] = [];
	const unapplied: string[] = [];
	for (const label of labels) {
		for (const file of fs.readdirSync(path.join(h0, label)).filter((f) => f.endsWith(".jsonl")).sort()) {
			const steps = finalSteps(parseJsonl(fs.readFileSync(path.join(h0, label, file), "utf8")));
			if (!steps.some((s) => s.tool === "run_sim")) continue;
			const work = fs.mkdtempSync(path.join(os.tmpdir(), "rv5-replay-"));
			try {
				const ctx = { workspace: work, commands: { compile: ["iverilog", "-g2012", "-o", "{out}", "{files}"], simulate: ["vvp", "{out}"] }, exec: realExec, writtenFiles: new Set<string>() } as ToolContext;
				const seed = (rel: string) => {
					const dest = path.join(work, rel);
					if (!rel || fs.existsSync(dest) || !fs.existsSync(path.join(original, rel)) || !fs.statSync(path.join(original, rel)).isFile()) return;
					fs.mkdirSync(path.dirname(dest), { recursive: true });
					fs.copyFileSync(path.join(original, rel), dest);
				};
				for (const [k, step] of steps.entries()) {
					const name = String(step.tool);
					const args = (FILE_TOOLS.has(name) || name === "run_sim") ? argsOf(String(step.call), name) : undefined;
					if (!args) continue;
					for (const rel of [String(args.path ?? ""), String(args.design ?? ""), ...String(args.files ?? "").split(/\s+/)]) seed(rel);
					if (FILE_TOOLS.has(name)) {
						if (step.status !== "ok") continue;
						// A fresh context per edit: today's per-run edit guards must not refuse what the recorded run applied.
						const r = await tool(name).run(args, { ...ctx }).catch((e: Error) => ({ ok: false, text: e.message }));
						if (!r.ok && !applyRaw(work, name, args)) unapplied.push(`${label} ${file.slice(0, 3)}#${k + 1} ${name}: ${r.text.split("\n")[0]}`);
						continue;
					}
					const r = await tool("run_sim").run(args, ctx).catch((e: Error) => ({ ok: false, text: e.message }));
					const compiled = fs.existsSync(path.join(work, OUT_PATH)) ? fs.readFileSync(path.join(work, OUT_PATH), "utf8") : "";
					const narrow = narrowCounter(compiled);
					sims.push({ label, file, index: k + 1, recorded: outcome(String(step.result)), now: outcome(r.text), facts: r.text.split("\n").filter((l) => FACT.test(l)), ...(narrow ? { narrow } : {}), text: r.text });
					// A later compile must not see this one's output.
					fs.rmSync(path.join(work, OUT_PATH), { force: true });
				}
			} finally {
				fs.rmSync(work, { recursive: true, force: true });
			}
		}
	}
	return { sims, unapplied };
}

/** Facts on a corpus of designs compiled at their default parameters. */
export function corpus(dir: string): { compiled: number; facts: string[] } {
	const folders = new Map<string, string[]>();
	const walk = (d: string) => {
		for (const e of fs.readdirSync(d, { withFileTypes: true })) {
			if (e.isDirectory()) { if (!/^(checks|reference-checker|node_modules|\.git)$/.test(e.name)) walk(path.join(d, e.name)); continue; }
			if (/\.s?v$/.test(e.name)) folders.set(d, [...(folders.get(d) ?? []), path.join(d, e.name)]);
		}
	};
	walk(dir);
	const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "rv5-corpus-")), "sim.out");
	const facts: string[] = [];
	let compiled = 0;
	const run = (files: string[]) => {
		if (spawnSync("iverilog", ["-g2012", "-o", out, ...files], { windowsHide: true }).status !== 0) return false;
		compiled++;
		const sources = files.map((f) => ({ rel: path.relative(dir, f).replace(/\\/g, "/"), text: fs.readFileSync(f, "utf8") }));
		for (const fact of widthFacts(fs.readFileSync(out, "utf8"), sources, dir)) facts.push(fact);
		return true;
	};
	for (const [, files] of folders) if (!run(files)) for (const f of files) run([f]);
	return { compiled, facts };
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename) && process.argv.includes("--corpus")) {
	if (process.argv.includes("--iverilog")) process.env.PATH = `${process.argv[process.argv.indexOf("--iverilog") + 1]}${path.delimiter}${process.env.PATH ?? ""}`;
	const { compiled, facts } = corpus(path.resolve(process.argv[process.argv.indexOf("--corpus") + 1]!));
	console.log(`compiled: ${compiled}; facts: ${facts.length}`);
	for (const fact of facts) console.log(`  ${fact}`);
} else if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
	const [h0, original] = process.argv.slice(2);
	const all = fs.readdirSync(h0!).filter((d) => /-s\d+$/.test(d) && fs.statSync(path.join(h0!, d)).isDirectory()).sort();
	const labels = process.argv.includes("--labels") ? process.argv[process.argv.indexOf("--labels") + 1]!.split(",") : all;
	const bin = process.argv.includes("--iverilog") ? process.argv[process.argv.indexOf("--iverilog") + 1] : undefined;
	const { sims, unapplied } = await replay(h0!, original!, labels, bin);
	const id = (s: SimReplay) => `${s.label} ${s.file.slice(0, 3)}#${s.index}`;
	const same = sims.filter((s) => s.recorded === s.now);
	console.log(`run_sim calls: ${sims.length}; replayed outcome equals the recorded one: ${same.length}`);
	const mustFire = sims.filter((s) => s.recorded === "failed" && s.now === "failed" && s.narrow);
	console.log(`recorded failing simulations with the narrow counter at 8/16: ${mustFire.length}; facts fire on ${mustFire.filter((s) => s.facts.length).length}`);
	for (const s of mustFire) console.log(`  ${id(s).padEnd(28)} ${s.narrow} -> ${s.facts.length ? s.facts[0] : "SILENT"}`);
	const passing = sims.filter((s) => s.recorded === "passed");
	console.log(`recorded passing simulations: ${passing.length}; facts fire on ${passing.filter((s) => s.facts.length).length}`);
	const otherFail = sims.filter((s) => s.now === "failed" && !s.narrow && s.facts.length);
	console.log(`other failing simulations where facts fire: ${otherFail.length}`);
	for (const s of otherFail) console.log(`  ${id(s).padEnd(28)} ${s.facts.join(" | ")}`);
	const differ = sims.filter((s) => s.recorded !== s.now);
	console.log(`replayed outcome differs from the recorded one: ${differ.length}`);
	for (const s of differ) console.log(`  ${id(s).padEnd(28)} recorded ${s.recorded}, now ${s.now}${s.narrow ? ` (${s.narrow})` : ""}${s.facts.length ? `; fires: ${s.facts[0]}` : ""}`);
	console.log(`recorded successful file edits that did not apply again: ${unapplied.length}`);
	for (const u of unapplied) console.log(`  ${u}`);
	if (process.argv.includes("--show")) for (const s of sims) console.log(`\n=== ${id(s)} recorded ${s.recorded} now ${s.now}\n${s.text.slice(0, 1500)}`);
}
