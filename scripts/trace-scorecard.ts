// Daily H0 scorecard over recorded live-run traces. Read-only: never touches workspaces or the model.
// Usage: npx tsx scripts/trace-scorecard.ts <dir> --labels r1,r2,r3,ab1 [--grades grades.json] [--json]
// Traces are <dir>/<task>-<label>.jsonl. grades.json maps "<task>-<label>" to {"pass":bool,"unsupportedClaim":bool},
// written from the independent checks, never from the agent's own answer.
// Round gate (Codex CR-08): --round <tasks.json> --expect-rev R --expect-approve A --expect-digest D, with <dir> one label's
// folder (meta.txt, DONE, traces): an incomplete round prints its problems and exits 3 before any score.
import fs from "node:fs";
import path from "node:path";
import { aggregate, parseJsonl, readTrace, roundCompleteness, roundScores, scoreTrace, type Grade, type TraceScore } from "../src/scorecard.ts";

const argv = process.argv.slice(2);
const dir = argv[0];
if (!dir) { console.error("usage: trace-scorecard <dir> --labels a,b [--grades file] [--json]"); process.exit(2); }
const opt = (name: string) => { const i = argv.indexOf(name); return i === -1 ? undefined : argv[i + 1]; };
const labels = (opt("--labels") ?? "").split(",").filter(Boolean);
const grades: Record<string, Grade> = opt("--grades") ? JSON.parse(fs.readFileSync(opt("--grades")!, "utf8")) : {};
let roundRows: TraceScore[] | undefined;
let ungraded: string[] = [];
if (opt("--round")) {
	const label = labels[0];
	if (labels.length !== 1 || !opt("--expect-rev") || !opt("--expect-approve") || !opt("--expect-digest")) { console.error("--round needs one --labels value and --expect-rev, --expect-approve, --expect-digest"); process.exit(2); }
	const taskIds = (JSON.parse(fs.readFileSync(opt("--round")!, "utf8")) as { id: string }[]).map((t) => t.id);
	const read = (file: string) => { try { return fs.readFileSync(path.join(dir, file), "utf8"); } catch { return undefined; } };
	const parsed = taskIds.map((id) => { const text = read(`${id}-${label}.jsonl`); return [id, text === undefined ? undefined : readTrace(text)] as const; });
	const traces = Object.fromEntries(parsed.map(([id, t]) => [id, t?.events]));
	const traceProblems = Object.fromEntries(parsed.map(([id, t]) => [id, t?.problem]));
	// What grading reads besides the trace (h0/run.sh): the task's workspace and its changed-file list.
	const missingArtifacts = Object.fromEntries(taskIds.map((id) => [id, [`work/${id}`, `changed-${id}.txt`].filter((p) => !fs.existsSync(path.join(dir, p)))]));
	const round = roundCompleteness({ meta: read("meta.txt") ?? "", done: read("DONE") !== undefined, taskIds, traces, traceProblems, missingArtifacts, expected: { revision: opt("--expect-rev")!, approveAll: opt("--expect-approve")!, modelDigest: opt("--expect-digest")! } });
	if (!round.complete) { console.error(`round ${label} is not complete; not scored:\n- ${round.problems.join("\n- ")}`); process.exit(3); }
	// Rows come from the validated task list (Codex CR-08): timeouts stay in, other traces in the folder are ignored.
	const rows = roundScores({ label: label!, tasks: round.tasks, traces, grades });
	if (rows.problems.length) { console.error(`round ${label} has contradictory grades; not scored:\n- ${rows.problems.join("\n- ")}`); process.exit(3); }
	roundRows = rows.scores;
	ungraded = rows.ungraded;
	console.log(`Round ${label}: complete, ${round.tasks.filter((t) => t.outcome === "ran").length} ran, ${round.tasks.filter((t) => t.outcome === "timeout").length} timed out (kept as failures). Process completion is not a score.\n`);
}
const files = fs.readdirSync(dir).filter((f) => f.endsWith(".jsonl") && (labels.length === 0 || labels.some((l) => f.endsWith(`-${l}.jsonl`)))).sort();
const scores: TraceScore[] = roundRows ?? files.map((f) => scoreTrace(f.replace(/\.jsonl$/, ""), parseJsonl(fs.readFileSync(path.join(dir, f), "utf8"))));

if (argv.includes("--json")) {
	console.log(JSON.stringify({ scores: scores.map(({ answer, calls, ...rest }) => ({ ...rest, calls: calls.length })), aggregate: aggregate(scores, grades) }, null, 2));
	process.exit(0);
}
const pct = (a: number, b: number) => b ? `${Math.round((100 * a) / b)}%` : "-";
console.log("| Run | Pass | Locale | s | Model calls | Peak ctx | Calls | Failed | Blocked | Denied | Repeats | Changed | Verification | First failure |");
console.log("|---|---|---|---|---|---|---|---|---|---|---|---|---|---|");
for (const s of scores) {
	const g = grades[s.label];
	const failed = s.calls.filter((c) => !["ok", "blocked", "rejected"].includes(c.status)).length;
	console.log(`| ${s.label} | ${g ? (g.pass ? "✓" : "✗") + (g.unsupportedClaim ? " claim" : "") : "?"} | ${s.locale} | ${Math.round(s.elapsedMs / 1000)} | ${s.modelCalls} | ${s.peakContext} | ${s.calls.length} | ${failed} | ${s.calls.filter((c) => c.status === "blocked").length} | ${s.calls.filter((c) => c.status === "rejected").length} | ${s.repeats} | ${s.changedFiles.length} | ${s.verification} | ${s.firstFailure ?? ""} |`);
}
if (ungraded.length) { console.log(`\nUngraded: ${ungraded.join(", ")}. No pass rate is given until every run has an independent grade.`); process.exit(0); }
for (const label of labels.length ? labels : [""]) {
	const group = scores.filter((s) => !label || s.label.endsWith(`-${label}`));
	const a = aggregate(group, grades);
	console.log(`\n**${label || "all"}**: ${a.passes}/${a.runs} pass · calls ${a.calls} (failed ${a.failedCalls} ${pct(a.failedCalls, a.calls)}, blocked ${a.blocked}, denied ${a.denied}) · repeats ${a.repeats} (${pct(a.repeats, a.calls)}) · empty searches ${a.emptySearches} · recovered ${a.recovered}/${a.withInitialFailure} · unsupported claims ${a.unsupportedClaims} · ${Math.round(a.elapsedMs / 1000)} s (${a.msPerPass ? Math.round(a.msPerPass / 1000) + " s/pass" : "no pass"}) · prompt ${a.promptTokens} / output ${a.outputTokens} tokens · peak ctx ${a.peakContext}`);
}
const all = aggregate(scores, grades);
console.log("\n| Tool | ok | failed | blocked | denied | success |\n|---|---|---|---|---|---|");
for (const [tool, r] of Object.entries(all.byTool).sort((a, b) => (b[1].ok + b[1].failed) - (a[1].ok + a[1].failed))) {
	console.log(`| ${tool} | ${r.ok} | ${r.failed} | ${r.blocked} | ${r.denied} | ${pct(r.ok, r.ok + r.failed + r.blocked + r.denied)} |`);
}
console.log("\n| Category | count |\n|---|---|");
for (const [k, n] of Object.entries(all.categories).sort((a, b) => (b[1] ?? 0) - (a[1] ?? 0))) console.log(`| ${k} | ${n} |`);
