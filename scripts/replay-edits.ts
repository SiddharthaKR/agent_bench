// Daily H0/H1 replay: run each recorded edit_text call through today's parser and planner against an unchanged copy
// of the original project. Read-only: plans in memory, never writes. Calls made after an earlier file change in the same
// run are marked, since the file they targeted was no longer the original.
// Usage: npx tsx scripts/replay-edits.ts <trace-dir> <original-project> --labels r1,r2,r3,ab1
import fs from "node:fs";
import path from "node:path";
import { parseJsonl, finalSteps } from "../src/scorecard.ts";
import { parseReply } from "../src/protocol.ts";
import { editTexts, planEditText } from "../src/tools/edit_text.ts";

const [dir, original] = process.argv.slice(2);
const i = process.argv.indexOf("--labels");
const labels = i === -1 ? [] : process.argv[i + 1]!.split(",");
const totals = new Map<string, number>();
for (const f of fs.readdirSync(dir!).filter((f) => f.endsWith(".jsonl") && (!labels.length || labels.some((l) => f.endsWith(`-${l}.jsonl`)))).sort()) {
	const events = parseJsonl(fs.readFileSync(path.join(dir!, f), "utf8"));
	const fileAt = events.flatMap((e, k) => e.type === "file" ? [k] : []);
	for (const step of finalSteps(events)) {
		if (step.tool !== "edit_text") continue;
		const parsed = parseReply(String(step.call));
		if (parsed.kind !== "call") continue;
		const args = parsed.call.args as Record<string, unknown>;
		if (parsed.call.body !== undefined) args.content = parsed.call.body;
		const rel = String(args.path ?? "");
		const abs = path.join(original!, rel);
		const after = fileAt.some((k) => k < events.indexOf(step));
		let outcome: string;
		if (!fs.existsSync(abs)) outcome = "file-not-in-original";
		else {
			const source = fs.readFileSync(abs, "utf8").replace(/\r\n?/g, "\n");
			const texts = editTexts(args, source);
			if (!texts.ok) outcome = "format";
			else {
				const plan = planEditText(source, texts.oldText, texts.newText, false, rel);
				outcome = plan.ok ? (texts.recovered ? "recovered-ok" : "ok") : /matches \d+ places/.test(plan.text) ? "ambiguous" : "no-match";
			}
		}
		const key = `${step.status === "ok" ? "was-ok" : "was-failed"} -> ${outcome}${after ? " (after an earlier change)" : ""}`;
		totals.set(key, (totals.get(key) ?? 0) + 1);
		console.log(`${f.padEnd(26)} ${String(step.status).padEnd(7)} ${key}`);
	}
}
console.log("\n" + [...totals].map(([k, n]) => `${n}  ${k}`).join("\n"));
