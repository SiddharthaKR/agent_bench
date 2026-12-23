// RV6 replay, read-only for the traces and the original project: rebuild each run's files (the original project plus the
// run's recorded successful file edits, in order, in a temporary copy) and run tcl_check on every .tcl file right after
// each recorded successful edit to it, as a session with Settings → Safe Tcl check on would let the model do. Reports
// what each result would have said: ran and passed, ran and failed (Tcl error, exit code, blocked, timeout), not
// checkable here (a Vivado command), or no check.
// Usage: npx tsx scripts/replay-tcl-check.ts <h0-dir> <original-project> [--labels a,b] [--show]
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseJsonl, finalSteps } from "../src/scorecard.ts";
import { parseReply } from "../src/protocol.ts";
import { checkCall } from "../src/model.ts";
import { ALL_TOOLS, realExec } from "../src/tools/index.ts";
import { runTclCheck, tclCheckRan } from "../src/tools/tcl_check.ts";
import type { ToolContext, ToolSpec } from "../src/types.ts";

const FILE_TOOLS = new Set(["write_file", "replace_lines", "edit_text"]);
const tool = (name: string) => ALL_TOOLS.find((t) => t.name === name) as ToolSpec;
type Args = Record<string, string | number>;
export type TclReplay = { label: string; file: string; index: number; path: string; kind: "passed" | "failed" | "not-checkable" | "other"; first: string; text: string };

function argsOf(call: string, name: string): Args | undefined {
	const parsed = parseReply(call);
	if (parsed.kind !== "call" || parsed.call.name !== name) return undefined;
	const checked = checkCall(parsed.call, [tool(name)]);
	return checked.ok ? { ...checked.args } as Args : undefined;
}

export async function replay(h0: string, original: string, labels: string[]): Promise<{ runs: TclReplay[]; unapplied: string[] }> {
	const runs: TclReplay[] = [];
	const unapplied: string[] = [];
	for (const label of labels) {
		for (const file of fs.readdirSync(path.join(h0, label)).filter((f) => f.endsWith(".jsonl")).sort()) {
			const steps = finalSteps(parseJsonl(fs.readFileSync(path.join(h0, label, file), "utf8")));
			const tclEdit = (s: { tool?: unknown; call?: unknown }) => FILE_TOOLS.has(String(s.tool)) && /^\s*path\s*:\s*\S+\.tcl\s*$/im.test(String(s.call));
			if (!steps.some(tclEdit)) continue;
			const work = fs.mkdtempSync(path.join(os.tmpdir(), "rv6-replay-"));
			try {
				const ctx = { workspace: work, commands: { compile: [], simulate: [] }, exec: realExec, writtenFiles: new Set<string>() } as ToolContext;
				for (const [k, step] of steps.entries()) {
					const name = String(step.tool);
					if (!FILE_TOOLS.has(name) || step.status !== "ok") continue;
					const args = argsOf(String(step.call), name);
					if (!args) continue;
					const rel = String(args.path ?? "");
					const src = path.join(original, rel);
					if (rel && !fs.existsSync(path.join(work, rel)) && fs.existsSync(src) && fs.statSync(src).isFile()) {
						fs.mkdirSync(path.dirname(path.join(work, rel)), { recursive: true });
						fs.copyFileSync(src, path.join(work, rel));
					}
					const r = await tool(name).run(args, { ...ctx }).catch((e: Error) => ({ ok: false, text: e.message }));
					if (!r.ok) { unapplied.push(`${label} ${file.slice(0, 3)}#${k + 1} ${name}: ${r.text.split("\n")[0]}`); continue; }
					if (!/\.tcl$/i.test(rel)) continue;
					const checked = await runTclCheck(ctx, rel);
					const first = checked.text.split("\n")[0]!;
					const kind = /^Not checkable here/.test(first) ? "not-checkable" : tclCheckRan(checked.text) ? (checked.ok ? "passed" : "failed") : "other";
					runs.push({ label, file, index: k + 1, path: rel, kind, first, text: checked.text });
				}
			} finally {
				fs.rmSync(work, { recursive: true, force: true });
			}
		}
	}
	return { runs, unapplied };
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
	const [h0, original] = process.argv.slice(2);
	const all = fs.readdirSync(h0!).filter((d) => /-s\d+$/.test(d) && fs.statSync(path.join(h0!, d)).isDirectory()).sort();
	const labels = process.argv.includes("--labels") ? process.argv[process.argv.indexOf("--labels") + 1]!.split(",") : all;
	const { runs, unapplied } = await replay(h0!, original!, labels);
	const count = (kind: TclReplay["kind"]) => runs.filter((r) => r.kind === kind).length;
	const files = new Set(runs.map((r) => `${r.label} ${r.file}`));
	console.log(`runs with a .tcl edit: ${files.size}; tcl_check after each edit: ${runs.length}`);
	console.log(`  ran and passed: ${count("passed")}; ran and failed: ${count("failed")}; not checkable here: ${count("not-checkable")}; other: ${count("other")}`);
	// The last result per run: what the model would have seen after its final edit.
	const last = [...files].map((f) => runs.filter((r) => `${r.label} ${r.file}` === f).at(-1)!);
	console.log(`after each run's last .tcl edit: passed ${last.filter((r) => r.kind === "passed").length}, failed ${last.filter((r) => r.kind === "failed").length}, not checkable ${last.filter((r) => r.kind === "not-checkable").length}, other ${last.filter((r) => r.kind === "other").length}`);
	for (const r of runs) console.log(`  ${`${r.label} ${r.file.slice(0, 3)}#${r.index}`.padEnd(24)} ${r.kind.padEnd(13)} ${r.first.slice(0, 150)}`);
	if (process.argv.includes("--show")) for (const r of runs) console.log(`\n--- ${r.label} ${r.file}#${r.index}\n${r.text}`);
	if (unapplied.length) console.log(`edits today's tools refuse (not applied): ${unapplied.length}`);
	for (const u of unapplied) console.log(`  ${u}`);
}
