/**
 * E3 replay: recompute the hint funnel of a finished sweep from its traces, without touching the sweep.
 * Usage: tsx examples/eval/scripts/e3_hint_replay.ts <sweep dir> [arm-prefix=on] [out dir=runs/e3-replay]
 * Reads the historical sweep layout and the paired driver layout described by its manifest.
 * Writes only under the output directory.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { readTraceLedger } from "../../../src/trace-ledger.ts";
import { discoverE1, traceFiles } from "../src/edit-policy-report.ts";

const [sweep, arm = "on", outDir = "runs/e3-replay"] = process.argv.slice(2);
if (!sweep) { console.error("usage: e3_hint_replay.ts <sweep dir> [arm] [out dir]"); process.exit(2); }

const readJson = (file: string): any => { try { return JSON.parse(readFileSync(file, "utf8")); } catch { return undefined; } };
const dirs = (dir: string) => existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name).sort() : [];

interface Row { trial: string; traces: number; workflow: { eligible: number | null; generated: number | null; attached: number | null; attachedOrDelivered: number | null }; promptRule: number | null; promptLibrary: number | null; toolRule: number | null; toolLibrary: number | null; legacyAgentCounter: number | null }
const rows: Row[] = [];
const manifest = readJson(path.join(sweep, "manifest.json"));
const paired = Array.isArray(manifest?.schedule);
const locations = paired ? discoverE1(sweep, [arm]).map(l => ({ trial: `${arm}-r${l.repeat}/${l.task}`, dir: l.dir })) : dirs(sweep).filter(d => d.startsWith(`${arm}-r`)).flatMap(rep => {
	const base = path.join(sweep, rep, "rtl-debug");
	return dirs(base).map(task => ({ trial: `${rep}/${task}`, dir: path.join(base, task) }));
});
if (paired && (!manifest.endedAt || !locations.length || locations.length !== manifest.schedule.filter((entry: string) => entry.startsWith(`${arm}-r`)).length)) {
	throw Error(`Incomplete schedule for hint replay of ${arm}.`);
}
for (const { trial, dir } of locations) {
	const funnel = readJson(path.join(dir, "workflow-state.json"))?.hintFunnel ?? readJson(path.join(dir, "result.json"))?.hintFunnel;
	const runtime = path.join(dir, "factory-runtime");
	const traceDirs = paired ? traceFiles(dir).map(file => path.dirname(file)) : dirs(runtime).filter(d => d !== "factory").map(d => path.join(runtime, d));
	const ledgers = traceDirs.map(d => readTraceLedger(d));
	const known = ledgers.length > 0 && ledgers.every(l => l.hints);
	const sum = (pick: (l: (typeof ledgers)[number]) => number) => known ? ledgers.reduce((n, l) => n + pick(l), 0) : null;
	const legacy = readJson(path.join(dir, "run-record.json"))?.features?.errorHints?.delivered;
	rows.push({
		trial, traces: traceDirs.length,
		workflow: { eligible: funnel?.eligible ?? null, generated: funnel?.generated ?? null, attached: funnel?.attached ?? null, attachedOrDelivered: funnel?.delivered ?? null },
		promptRule: sum(l => l.hints!.prompt.rule), promptLibrary: sum(l => l.hints!.prompt.library),
		toolRule: sum(l => l.hints!.toolResult.rule), toolLibrary: sum(l => l.hints!.toolResult.library),
		legacyAgentCounter: typeof legacy === "number" ? legacy : null,
	});
}

const add = (pick: (r: Row) => number | null) => rows.every(r => pick(r) !== null) ? rows.reduce((n, r) => n + pick(r)!, 0) : (rows.reduce((n, r) => n + (pick(r) ?? 0), 0) + "+ (some unknown)");
const hinted = rows.filter(r => (r.workflow.generated ?? 0) > 0 || (r.promptRule ?? 0) + (r.promptLibrary ?? 0) > 0);
const cell = (n: number | null) => n === null ? "?" : String(n);
const lines = [
	`# E3 hint replay: ${sweep} arm ${arm}`, "",
	"Scopes: workflow = hint lines in a retry task (request 1 of a worker trace); tool result = hint lines in later requests.",
	"Rule hints are built-in lines (`Hint: ...`); library hints carry the error-library provenance text.", "",
	"| scope | counter | total |", "|---|---|---|",
	`| trials | scheduled | ${rows.length} |`,
	`| trials | with a workflow hint generated | ${rows.filter(r => (r.workflow.generated ?? 0) > 0).length} |`,
	`| workflow | eligible failed checks (state) | ${add(r => r.workflow.eligible)} |`,
	`| workflow | hints generated (state) | ${add(r => r.workflow.generated)} |`,
	`| workflow | hints attached to worker tasks (state) | ${add(r => r.workflow.attached)} |`,
	`| workflow | hints delivered as recorded (state; attachment time before E3) | ${add(r => r.workflow.attachedOrDelivered)} |`,
	`| workflow | hint lines present in sent first requests (traces) | ${add(r => r.promptRule === null ? null : r.promptRule + r.promptLibrary!)} |`,
	`| tool result | rule hint lines in sent requests (traces) | ${add(r => r.toolRule)} |`,
	`| tool result | library hint lines in sent requests (traces) | ${add(r => r.toolLibrary)} |`,
	`| agent counter | features.errorHints.delivered (library provenance only) | ${add(r => r.legacyAgentCounter)} |`,
	"", "## Event-to-trial reconciliation (trials with any hint)", "",
	"| trial | traces | wf generated | wf delivered (state) | wf lines in requests | tool-result rule lines | library lines (both scopes) | agent counter |", "|---|---|---|---|---|---|---|---|",
	...hinted.map(r => `| ${r.trial} | ${r.traces} | ${cell(r.workflow.generated)} | ${cell(r.workflow.attachedOrDelivered)} | ${cell(r.promptRule === null ? null : r.promptRule + r.promptLibrary!)} | ${cell(r.toolRule)} | ${cell(r.toolLibrary === null ? null : r.toolLibrary + r.promptLibrary!)} | ${cell(r.legacyAgentCounter)} |`),
];
mkdirSync(outDir, { recursive: true });
const name = `${path.basename(path.resolve(sweep))}-${arm}`;
writeFileSync(path.join(outDir, `${name}.md`), lines.join("\n") + "\n");
writeFileSync(path.join(outDir, `${name}.json`), JSON.stringify(rows, null, 1));
console.log(lines.join("\n"));
