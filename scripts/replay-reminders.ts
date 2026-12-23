// RV1c replay, read-only: for every recorded "no successful check ran" / "has not run after the last edit" reminder in
// the session traces, would noAvailableCheck() now skip it? Changed files are the accepted file proposals before it.
// Usage: npx tsx scripts/replay-reminders.ts <h0-dir> --labels cd49f011-s1,c55ce795-s1
import fs from "node:fs";
import path from "node:path";
import { noAvailableCheck } from "../src/session.ts";

const [h0] = process.argv.slice(2);
const i = process.argv.indexOf("--labels");
const labels = i === -1 ? fs.readdirSync(h0!).filter((d) => fs.existsSync(path.join(h0!, d, "sessions"))) : process.argv[i + 1]!.split(",");
const tally: Record<string, { kept: number; skipped: number }> = {};
for (const label of labels) {
	const sessions = path.join(h0!, label, "sessions");
	for (const task of fs.readdirSync(sessions).sort()) {
		const run = fs.readdirSync(path.join(sessions, task)).find((d) => /fpga-session$/.test(d));
		if (!run) continue;
		const events = fs.readFileSync(path.join(sessions, task, run, "trace.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
		const changed = new Set<string>();
		for (const e of events) {
			if (e.type === "proposal" && e.state === "accepted" && e.kind !== "command" && e.path) changed.add(e.path);
			if (e.type !== "guard" || !/no successful check ran after the last edit|has not run after the last edit/.test(e.reason ?? "")) continue;
			const skipped = noAvailableCheck([...changed], 0, undefined);
			(tally[task] ??= { kept: 0, skipped: 0 })[skipped ? "skipped" : "kept"]++;
			console.log(`${label} ${task.padEnd(16)} ${skipped ? "skipped" : "kept   "} ${[...changed].join(" ")}`);
		}
	}
}
console.log(tally);
