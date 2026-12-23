// Daily H0/H1.3 replay: run each recorded search_code call again, read-only, against an unchanged original project,
// and compare match / no-match with the recorded result. Usage: npx tsx scripts/replay-search.ts <trace-dir> <original> --labels a,b [--show]
// [--values v1,v2]: per trace, which of these values appear anywhere in the rerun results (RV2: the t01 clock choices).
import fs from "node:fs";
import path from "node:path";
import { parseJsonl, finalSteps, searchOutcome } from "../src/scorecard.ts";
import { parseReply } from "../src/protocol.ts";
import { searchCode } from "../src/tools/search_code.ts";
import type { ToolContext } from "../src/types.ts";

const [dir, original] = process.argv.slice(2);
const i = process.argv.indexOf("--labels");
const labels = i === -1 ? [] : process.argv[i + 1]!.split(",");
const ctx = { workspace: path.resolve(original!) } as unknown as ToolContext;
const tally = new Map<string, number>();
const v = process.argv.indexOf("--values");
const values = v === -1 ? [] : process.argv[v + 1]!.split(",");
for (const f of fs.readdirSync(dir!).filter((f) => f.endsWith(".jsonl") && (!labels.length || labels.some((l) => f.endsWith(`-${l}.jsonl`)))).sort()) {
	const seen = new Set<string>();
	for (const step of finalSteps(parseJsonl(fs.readFileSync(path.join(dir!, f), "utf8")))) {
		if (step.tool !== "search_code" || step.status !== "ok") continue;
		const parsed = parseReply(String(step.call));
		if (parsed.kind !== "call") continue;
		const now = await searchCode.run(parsed.call.args as Record<string, unknown>, ctx);
		const key = `${searchOutcome(String(step.status), String(step.result)).outcome} -> ${searchOutcome(now.ok ? "ok" : "error", now.text).outcome}`;
		tally.set(key, (tally.get(key) ?? 0) + 1);
		for (const value of values) if (now.text.includes(value)) seen.add(value);
		if (process.argv.includes("--show")) console.log(`${f} ${key} :: ${JSON.stringify(parsed.call.args).slice(0, 140)} => ${now.text.split("\n")[0]!.slice(0, 120)}`);
	}
	if (values.length) console.log(`${f} values ${seen.size}/${values.length}: ${values.filter((x) => seen.has(x)).join(" ")}`);
}
console.log([...tally].map(([k, n]) => `${n}  ${k}`).join("\n"));
