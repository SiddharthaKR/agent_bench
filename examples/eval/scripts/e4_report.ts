// Offline E4 report. Run after the paired driver completes:
// npx tsx examples/eval/scripts/e4_report.ts --out runs/e4-recovery-20261210 --vivado-log runs/autonomous/vivado-windows.log
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { armStats, loadTrial, pairTrials, readTrace, toRow, traceFiles, type TrialSources } from "../src/edit-policy-report.ts";
import { comparePaired } from "../src/run-report.ts";
import type { WorkflowRunState } from "../../../src/shared/api.ts";

const ARMS = ["a-old", "b-new", "c-cheap"] as const;
const [CONTROL, CANDIDATE, REFERENCE] = ARMS;
interface Manifest {
	project: string;
	arms: { name: string }[];
	tasks: string[];
	schedule: string[];
	repeats: number;
	seconds: number;
	endedAt?: string;
}
interface Done {
	exit: number | null;
	startedAt: string;
	endedAt: string;
	wallSeconds: number;
}
interface Result {
	status?: string;
	independent?: string;
	privateVerdict?: string;
	terminalReason?: string;
}

function readJson<T>(file: string): T {
	return JSON.parse(fs.readFileSync(file, "utf8")) as T;
}

function completedSchedule(out: string) {
	const manifest = readJson<Manifest>(path.join(out, "manifest.json"));
	if (manifest.project !== "rtl-recovery" || manifest.arms.map(arm => arm.name).join(",") !== ARMS.join(",")) {
		throw new Error("Expected the E4 rtl-recovery manifest with a-old, b-new and c-cheap.");
	}
	const expected = new Map<string, { arm: (typeof ARMS)[number]; repeat: number; task: string }>();
	for (const task of manifest.tasks) {
		if (!/^rec-[\w-]+$/.test(task)) throw new Error(`Invalid recovery task ${task}`);
		for (let repeat = 1; repeat <= manifest.repeats; repeat++) {
			for (const arm of ARMS) expected.set(`${arm}-r${repeat}/${task}`, { arm, repeat, task });
		}
	}
	if (expected.size === 0 || expected.size !== manifest.tasks.length * manifest.repeats * ARMS.length
		|| expected.size !== manifest.schedule.length || new Set(manifest.schedule).size !== expected.size
		|| manifest.schedule.some(key => !expected.has(key))) {
		throw new Error("E4 manifest schedule does not match its tasks, arms and repeats.");
	}
	const missing = manifest.schedule.filter(key => !fs.existsSync(path.join(out, key, "DONE")));
	if (!manifest.endedAt || missing.length) {
		throw new Error(`E4 run incomplete. ${manifest.schedule.length - missing.length}/${manifest.schedule.length} DONE markers. Wait for the driver to finish.`);
	}
	return { manifest, entries: manifest.schedule.map(key => ({ key, ...expected.get(key)! })) };
}

function readVivadoLog(file: string | undefined) {
	if (file === undefined || !fs.existsSync(file)) return null;
	const ranges: { start: number; end: number }[] = [];
	let start: number | undefined;
	for (const line of fs.readFileSync(file, "utf8").trim().split(/\r?\n/)) {
		const [event, timestamp] = line.trim().split(/\s+/);
		const time = Date.parse(timestamp ?? "");
		if (event === "VIVADO_START" && Number.isFinite(time) && start === undefined) start = time;
		else if (event === "VIVADO_END" && start !== undefined && time >= start) {
			ranges.push({ start, end: time });
			start = undefined;
		} else return null;
	}
	return start === undefined ? ranges : null;
}

function secondsBetween(from: number, to: number): number | null {
	return Number.isFinite(to - from) && to >= from ? (to - from) / 1000 : null;
}

export function buildRecoveryReport(out: string, sources: TrialSources, vivadoLog?: string) {
	const { manifest, entries } = completedSchedule(out);
	const vivado = readVivadoLog(vivadoLog);
	const trials = entries.map(({ key, arm, repeat, task }) => {
		const outer = path.join(out, key);
		const done = readJson<Done>(path.join(outer, "DONE"));
		const native = path.join(outer, "rtl-recovery", task);
		const staged = path.join(outer, "rtl-debug", task);
		const dir = fs.existsSync(staged) ? staged : native;
		const base = loadTrial({ arm, repeat, task, dir }, sources);
		const resultPath = path.join(dir, "result.json");
		const result = fs.existsSync(resultPath) ? readJson<Result>(resultPath) : undefined;
		const statePath = path.join(dir, "workflow-state.json");
		const factory = fs.existsSync(statePath) ? readJson<WorkflowRunState>(statePath).factory : undefined;
		const invalid = done.exit !== 0 || !result || result.status === "invalid";
		const judgePassed = result?.independent === "pass" || (result?.independent === undefined && result?.privateVerdict === "PASS");
		const judgeFailed = result?.independent === "fail" || (result?.independent === undefined && result?.privateVerdict === "FAIL");
		const pass = !invalid && base.pass && judgePassed;
		// This recovery-only workflow checks the starting failure before repair. Its final public status is unknown.
		const publicPass = arm === REFERENCE ? null : base.publicPass;
		const start = Date.parse(done.startedAt);
		const end = Date.parse(done.endedAt);
		const traces = traceFiles(dir).map(readTrace);
		const attempts = traces.map(events => {
			const timestamp = (type: string) => Date.parse(String(events.find(e => e.type === type)?.t ?? ""));
			return { request: timestamp("request"), start: timestamp("run_start") };
		}).filter(a => Number.isFinite(a.request)).sort((a, b) => a.request - b.request);
		const first = attempts[0];
		const reachedBudget = base.seconds !== null && base.seconds >= manifest.seconds;
		const budget = reachedBudget && (result?.terminalReason === "stopped"
			|| traces.some(events => events.some(e => e.type === "run_end" && e.reason === "time")));
		const outcome = invalid ? "infrastructure loss" : pass ? "recovered" : budget ? "budget exhausted"
			: base.requests === 0 ? "no repair request" : base.requests === null ? "unknown repair opportunity" : "repair failed";
		const vivadoOverlap = vivado && Number.isFinite(start) && Number.isFinite(end)
			? vivado.some(window => start < window.end && window.start < end) : null;
		return {
			...base, dir: path.relative(out, dir).replace(/\\/g, "/"), invalid,
			infraNote: invalid ? (done.exit !== 0 ? `evaluator exit ${done.exit}` : result ? "recorded invalid verdict" : "missing result.json") : undefined,
			pass, firstAttempt: false, recovered: pass, publicPass, publicPassJudgeFail: !invalid && publicPass === true && judgeFailed,
			independent: judgePassed ? "pass" : judgeFailed ? "fail" : "unknown",
			outcome, wallSeconds: done.wallSeconds, terminalReason: result?.terminalReason ?? null,
			rejectedRevisions: factory ? (factory.rejectedRevisions ?? []).length : null,
			lostCheckRollbacks: factory ? (factory.rejectedRevisions ?? []).filter(r => r.reason.startsWith("lost passing check ")).length : null,
			firstRequestSeconds: first ? secondsBetween(start, first.request) : null,
			workerStartupSeconds: first ? secondsBetween(first.start, first.request) : null,
			vivadoOverlap,
		};
	});
	const pairedTrials = pairTrials(trials, CONTROL, CANDIDATE);
	const completeTasks = new Set(manifest.tasks.filter(task =>
		trials.filter(t => t.task === task && t.arm !== REFERENCE && !t.invalid).length === 2 * manifest.repeats));
	const majority = comparePaired(trials.map(t => toRow(completeTasks.has(t.task) ? t : { ...t, invalid: true })), CONTROL, CANDIDATE);
	const summary = ARMS.map(arm => {
		const mine = trials.filter(t => t.arm === arm);
		const stats = armStats(arm, mine);
		const known = (values: (number | null)[]) => values.filter((v): v is number => v !== null).sort((a, b) => a - b);
		const startup = known(mine.map(t => t.workerStartupSeconds));
		const rejections = known(mine.map(t => t.rejectedRevisions));
		const rollbacks = known(mine.map(t => t.lostCheckRollbacks));
		const first = known(mine.map(t => t.firstRequestSeconds));
		return {
			...stats, scheduledWallSeconds: mine.reduce((total, t) => total + t.wallSeconds, 0),
			factoryStates: rejections.length, rejectedRevisions: rejections.reduce((a, b) => a + b, 0),
			lostCheckRollbacks: rollbacks.reduce((a, b) => a + b, 0),
			independentPasses: mine.filter(t => !t.invalid && t.independent === "pass").length,
			budgetExhausted: mine.filter(t => t.outcome === "budget exhausted").length,
			noRepairRequest: mine.filter(t => t.outcome === "no repair request").length,
			firstRequestSamples: first.length, firstRequestSlow: first.filter(seconds => seconds >= 10).length,
			workerStartupSamples: startup.length, workerStartupSlow: startup.filter(seconds => seconds >= 10).length,
			vivadoOverlap: mine.some(t => t.vivadoOverlap === null) ? null : mine.filter(t => t.vivadoOverlap).length,
		};
	});
	const number = (value: number | null) => value === null ? "unknown" : value.toFixed(1);
	const listing = (items: string[]) => items.join(", ") || "none";
	const lines = [
		"# E4 recovery comparison",
		"",
		`${manifest.tasks.length} starting candidates × ${manifest.repeats} repeats × ${ARMS.length} arms. ${manifest.seconds} s evaluator budget per trial.`,
		"Each candidate began as a known public failure. A recovery requires an independent pass and a verified final verdict. The c-cheap workflow serves as a strategy reference. Its public check runs before the repair.",
		"",
		"| Arm | Recoveries / scheduled | Independent passes | Infrastructure losses | Budget exhausted | No repair request | Final public pass, judge fail | Rejected revisions / lost-check rollbacks |",
		"|---|---|---|---|---|---|---|---|",
		...summary.map(s => `| ${s.arm} | ${s.solved}/${s.scheduled} | ${s.independentPasses} | ${s.invalid} | ${s.budgetExhausted} | ${s.noRepairRequest} | ${s.arm === REFERENCE ? "unknown" : s.publicPassJudgeFail} | ${s.factoryStates ? `${s.rejectedRevisions} / ${s.lostCheckRollbacks} (${s.factoryStates} states)` : "n/a"} |`),
		"",
		"## Paired comparison of b-new and a-old",
		"",
		"| Unit | Pairs | Both pass | Gained | Lost | Both fail | Exact sign p |",
		"|---|---|---|---|---|---|---|",
		`| Candidate and repeat | ${pairedTrials.both} | ${pairedTrials.bothPass} | ${pairedTrials.gained} | ${pairedTrials.lost} | ${pairedTrials.bothFail} | ${pairedTrials.signTestP?.toFixed(3) ?? "n/a"} |`,
		`| Candidate majority with all repeats | ${majority.tasks.length} | ${majority.counts.bothPass} | ${majority.counts.gained} | ${majority.counts.lost} | ${majority.counts.bothFail} | ${majority.signTestP?.toFixed(3) ?? "n/a"} |`,
		"",
		`Gained pairs · ${listing(pairedTrials.gainedKeys)}`,
		`Lost pairs · ${listing(pairedTrials.lostKeys)}`,
		`Majority gains · ${listing(majority.tasks.filter(t => t.category === "gained").map(t => t.task))}`,
		`Majority losses · ${listing(majority.tasks.filter(t => t.category === "lost").map(t => t.task))}`,
		`Candidates missing a valid repeat in either arm · ${listing(majority.excludedTasks)}`,
		"",
		"## Cost and timing",
		"",
		"Wall time includes evaluator startup and any infrastructure losses. Request and token costs cover valid trials. Timing counts show samples at or above 10 s over trials with timestamps.",
		"",
		"| Arm | Requests | Output tokens | Driver wall s | Wall s / recovery | Driver to first request ≥10 s | Worker to first request ≥10 s | Logged Vivado overlap |",
		"|---|---|---|---|---|---|---|---|",
		...summary.map(s => `| ${s.arm} | ${s.requests ?? "unknown"} | ${s.tokens ?? "unknown"} | ${number(s.scheduledWallSeconds)} | ${number(s.solved ? s.scheduledWallSeconds / s.solved : null)} | ${s.firstRequestSlow}/${s.firstRequestSamples} | ${s.workerStartupSlow}/${s.workerStartupSamples} | ${s.vivadoOverlap ?? "unknown"} |`),
		"",
		"## Scheduled trials",
		"",
		"| Arm | Repeat | Candidate | Outcome | Evaluator verdict | Judge | Worker terminal reason | Final changed lines | First request s |",
		"|---|---|---|---|---|---|---|---|---|",
		...trials.map(t => `| ${t.arm} | ${t.repeat} | ${t.task} | ${t.infraNote ?? t.outcome} | ${t.verdict} | ${t.independent} | ${t.terminalReason ?? "unknown"} | ${t.finalDiff?.changed ?? "unknown"} | ${number(t.firstRequestSeconds)} |`),
	];
	return { summary, trials, pairedTrials, majority, markdown: lines.join("\n") + "\n" };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const { values } = parseArgs({ options: { out: { type: "string" }, "vivado-log": { type: "string" } } });
	if (!values.out) throw new Error("Pass --out <completed E4 output directory>.");
	const evalRoot = path.resolve(import.meta.dirname, "..");
	const sources = { fixtureRoot: path.join(evalRoot, "fixtures", "rtl-recovery"), tasksRoot: path.join(evalRoot, "tasks", "rtl-recovery") };
	const { markdown, ...data } = buildRecoveryReport(values.out, sources, values["vivado-log"]);
	fs.writeFileSync(path.join(values.out, "report.md"), markdown);
	fs.writeFileSync(path.join(values.out, "trials.json"), JSON.stringify(data, null, "\t") + "\n");
	console.log(`Wrote report.md and trials.json to ${values.out}`);
}
