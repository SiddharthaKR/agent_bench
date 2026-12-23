// RV4 replay, read-only for the traces and the original project: rebuild each file as a recorded run had it (the original
// project plus that run's successful edits, applied in order), then send every recorded edit call that failed, as recorded,
// to today's tool in a temporary copy. Reports which now apply, and sends back every "ready to send" call a refusal offers,
// unchanged, on the same file, to check that it applies too. The compile guard uses Icarus when it is installed.
// Usage: npx tsx scripts/replay-edit-guards.ts <h0-dir> <original-project> --labels a,b [--show] [--iverilog <bin dir>]
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseJsonl, finalSteps } from "../src/scorecard.ts";
import { parseReply } from "../src/protocol.ts";
import { checkCall } from "../src/model.ts";
import { ALL_TOOLS, realExec } from "../src/tools/index.ts";
import type { ToolContext, ToolSpec } from "../src/types.ts";
import { pythonStructureRefusal } from "../src/tools/python_structure.ts";
import { sectionCompileRegression } from "../src/tools/tb_compile_guard.ts";

const EDIT = new Set(["write_file", "replace_lines", "edit_text", "tb_checks"]);
const tool = (name: string) => ALL_TOOLS.find((t) => t.name === name) as ToolSpec;

export type Outcome = { label: string; file: string; index: number; tool: string; recorded: string; /** applies: the tool and the session's guards accept it; guard: the tool accepts it and a session guard refuses it. */
	now: "applies" | "guard" | "refused"; text: string; written?: string; offers: { applies: boolean; text: string }[] };

/** The guards the session applies around an edit the tool accepts (src/session.ts): Python block structure, then the
 * compile check of a design file (here always allowed to compile). The file must still hold `before` on disk. */
async function sessionRefusal(ctx: ToolContext, rel: string, before: string | undefined, after: string): Promise<string | undefined> {
	const planned = { path: rel, before: before ?? "", after, isNew: before === undefined };
	return pythonStructureRefusal(planned, false) ?? await sectionCompileRegression(ctx, planned, undefined, false, true);
}

type Args = Record<string, string | number>;
function argsOf(call: string, name: string): Args | undefined {
	const parsed = parseReply(call);
	if (parsed.kind !== "call" || parsed.call.name !== name) return undefined;
	const checked = checkCall(parsed.call, [tool(name)]);
	return checked.ok ? { ...checked.args } as Args : undefined;
}

/** Every edit_text call written out in full in a refusal ("ready to send", "send exactly this"). */
export function offeredCalls(text: string): string[] {
	return [...text.matchAll(/^@tool edit_text\npath: [^\n]+\n---\n[\s\S]*?\n@end$/gm)].map((m) => m[0]);
}

export async function replay(h0: string, original: string, labels: string[], iverilog?: string): Promise<Outcome[]> {
	if (iverilog) process.env.PATH = `${iverilog}${path.delimiter}${process.env.PATH ?? ""}`;
	const out: Outcome[] = [];
	for (const label of labels) {
		for (const file of fs.readdirSync(path.join(h0, label)).filter((f) => f.endsWith(".jsonl")).sort()) {
			const work = fs.mkdtempSync(path.join(os.tmpdir(), "rv4-replay-"));
			try {
				const ctx: ToolContext = { workspace: work, commands: { compile: ["iverilog", "-g2012", "-o", "{out}", "{files}"], simulate: ["vvp", "{out}"] }, exec: realExec } as ToolContext;
				const seed = (rel: string) => {
					const dest = path.join(work, rel);
					if (fs.existsSync(dest) || !fs.existsSync(path.join(original, rel))) return;
					fs.mkdirSync(path.dirname(dest), { recursive: true });
					fs.copyFileSync(path.join(original, rel), dest);
				};
				const snapshot = (rel: string) => fs.existsSync(path.join(work, rel)) ? fs.readFileSync(path.join(work, rel)) : undefined;
				const restore = (rel: string, bytes: Buffer | undefined) => bytes === undefined ? fs.rmSync(path.join(work, rel), { force: true }) : fs.writeFileSync(path.join(work, rel), bytes);
				const steps = finalSteps(parseJsonl(fs.readFileSync(path.join(h0, label, file), "utf8")));
				for (const [k, step] of steps.entries()) {
					const name = String(step.tool);
					if (!EDIT.has(name)) continue;
					const args = argsOf(String(step.call), name);
					if (!args) continue;
					const rel = String(args.path ?? "");
					if (rel) seed(rel);
					if (step.status === "ok") {
						// The recorded run changed the file here: apply it so later calls see the file the model saw.
						await tool(name).run(args, ctx).catch(() => undefined);
						continue;
					}
					const before = snapshot(rel);
					const beforeText = before?.toString("utf8").replace(/\r\n?/g, "\n");
					// The tool first, then (with the file restored) the guards the session runs on what the tool would write.
					const attempt = async (call: Args, called: string) => {
						const r = await tool(called).run(call, ctx).catch((e: Error) => ({ ok: false, text: e.message }));
						const after = r.ok ? fs.readFileSync(path.join(work, rel), "utf8").replace(/\r\n?/g, "\n") : undefined;
						restore(rel, before);
						const guard = after !== undefined ? await sessionRefusal(ctx, rel, beforeText, after) : undefined;
						return { ok: r.ok && !guard, tool: r.ok, text: guard ?? r.text, after };
					};
					const result = await attempt(args, name);
					const written = result.ok ? result.after : undefined;
					const offers: Outcome["offers"] = [];
					for (const offered of result.ok ? [] : offeredCalls(result.text)) {
						const sent = await attempt(argsOf(offered, "edit_text")!, "edit_text");
						offers.push({ applies: sent.ok, text: sent.text });
					}
					out.push({ label, file, index: k + 1, tool: name, recorded: String(step.result), now: result.ok ? "applies" : result.tool ? "guard" : "refused", text: result.text, ...(written !== undefined ? { written } : {}), offers });
				}
			} finally {
				fs.rmSync(work, { recursive: true, force: true });
			}
		}
	}
	return out;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
	const [h0, original] = process.argv.slice(2);
	const labels = process.argv[process.argv.indexOf("--labels") + 1]!.split(",");
	const bin = process.argv.includes("--iverilog") ? process.argv[process.argv.indexOf("--iverilog") + 1] : undefined;
	const outcomes = await replay(h0!, original!, labels, bin);
	const id = (o: Outcome) => `${o.label.slice(0, 3)}${o.label.slice(-2)} ${o.file.slice(0, 3)}#${o.index}`;
	const groups: Record<string, Outcome[]> = {
		"a line numbers": outcomes.filter((o) => /still has the line numbers/.test(o.recorded)),
		"b short separator": outcomes.filter((o) => o.tool === "edit_text" && /equals signs on line/.test(o.recorded)),
		"c nested call": outcomes.filter((o) => o.tool === "edit_text" && /another call \(@tool/.test(o.recorded)),
	};
	for (const [name, list] of Object.entries(groups)) {
		const accepted = list.filter((o) => o.now !== "refused").length;
		console.log(`${name}: the tool accepts ${accepted} of ${list.length}; ${list.filter((o) => o.now === "guard").length} of those then refused by a session guard`);
		for (const o of list) console.log(`  ${id(o).padEnd(16)} ${o.now === "applies" ? "applies" : o.now === "guard" ? `tool accepts; session guard refuses: ${o.text.split("\n")[1]?.slice(0, 100) ?? ""}` : `refused: ${o.text.split("\n")[0]!.slice(0, 110)}`}`);
	}
	const offered = outcomes.flatMap((o) => o.offers.map((offer) => ({ o, offer })));
	console.log(`d offers: ${offered.filter((x) => x.offer.applies).length} of ${offered.length} offered calls apply when sent back unchanged`);
	for (const { o, offer } of offered) console.log(`  ${id(o).padEnd(16)} ${offer.applies ? "applies" : `REFUSED: ${offer.text.split("\n")[0]!.slice(0, 110)}`}`);
	if (process.argv.includes("--show")) for (const o of outcomes) console.log(`\n=== ${id(o)} ${o.tool} ${o.now}\n${o.text.slice(0, 1200)}`);
}
