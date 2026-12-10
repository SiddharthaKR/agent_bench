/**
 * E2 replay: run the versioned development checks (examples/eval/dev-checks/<version>/<task>/<module>.sv) over the
 * delivered RTL of a finished sweep and compare with the recorded judge verdicts. Read-only on the sweep.
 * Usage: tsx examples/eval/scripts/e2_devcheck_replay.ts [sweep dir=runs/r6-20261210] [out dir=runs/e2-devchecks-replay] [version=v1]
 * Reads <sweep>/<arm>-r<N>/rtl-debug/<task>/{result.json,work/rtl/<module>.sv}; writes replay.json and replay.md under the output.
 * The judge verdict is the recorded result.json `pass`; the private judge is never run or read here.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export type Outcome = "pass" | "fail" | "error";
export interface CheckResult { outcome: Outcome; text: string }

/** Simulate `design` (strictPorts also fails a changed port direction); against a `module public_repro` bench. A missing PASS marker or a compile error is not a pass. */
export function runBench(design: string, bench: string, strictPorts = false): CheckResult {
	const dir = mkdtempSync(path.join(os.tmpdir(), "devcheck-"));
	try {
		const out = path.join(dir, "sim.vvp");
		const c = spawnSync("iverilog", ["-g2012", "-s", "public_repro", "-o", out, design, bench], { encoding: "utf8", timeout: 30000 });
		if (c.error || c.status !== 0) return { outcome: "error", text: String(c.error ?? "") + c.stdout + c.stderr };
		// Port interface must be preserved: iverilog says so when a design turns an output into an input it drives.
		if (strictPorts && /port \S+ is coerced to inout/.test(c.stderr)) return { outcome: "fail", text: "interface: " + (c.stderr.split(/\r?\n/).find(l => /coerced to inout/.test(l)) ?? "") + " (port direction changed)" };
		const r = spawnSync("vvp", [out], { encoding: "utf8", timeout: 30000 });
		const text = (r.stdout ?? "") + (r.stderr ?? "");
		if (r.error) return { outcome: "error", text: String(r.error) + text };
		return { outcome: r.status === 0 && text.split(/\r?\n/).includes("PASS") ? "pass" : "fail", text };
	} finally { rmSync(dir, { recursive: true, force: true }); }
}

export const hasIverilog = (): boolean => spawnSync("iverilog", ["-V"], { encoding: "utf8" }).status === 0;

/** Every dev-checks task folder holds exactly one `<module>.sv`; return task id -> module and bench path. */
export function devChecks(root: string, version: string): { task: string; module: string; bench: string }[] {
	const base = path.join(root, "examples/eval/dev-checks", version);
	return readdirSync(base, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => {
		const file = readdirSync(path.join(base, e.name)).find(f => f.endsWith(".sv"))!;
		return { task: e.name, module: file.replace(/\.sv$/, ""), bench: path.join(base, e.name, file) };
	}).sort((a, b) => a.task.localeCompare(b.task));
}

const readJson = (file: string): any => { try { return JSON.parse(readFileSync(file, "utf8")); } catch { return undefined; } };

interface Row { trial: string; arm: string; repeat: number; task: string; judgePass: boolean; publicVerifiedInRun: boolean | null; frozenPublic: Outcome; dev: Outcome; class: string; firstMismatch?: string }

export function replay(root: string, sweep: string, version: string): Row[] {
	const rows: Row[] = [];
	const checks = devChecks(root, version);
	for (const armDir of readdirSync(sweep, { withFileTypes: true }).filter(e => e.isDirectory() && /^(on|off|cheap|raw)-r\d+$/.test(e.name)).map(e => e.name).sort()) {
		const [, arm = "", repeat = "0"] = /^(\w+)-r(\d+)$/.exec(armDir) ?? [];
		for (const c of checks) {
			const trialDir = path.join(sweep, armDir, "rtl-debug", c.task);
			const design = path.join(trialDir, "work/rtl", c.module + ".sv");
			const result = readJson(path.join(trialDir, "result.json"));
			if (!existsSync(design) || !result) continue;
			const frozen = runBench(design, path.join(root, "examples/eval/fixtures/rtl-debug/checks", c.module + ".sv"));
			const dev = runBench(design, c.bench, true);
			const judgePass = result.pass === true;
			const cls = judgePass && dev.outcome !== "pass" ? "WRONGLY-REJECTED (judge pass, dev " + dev.outcome + ")" :
				dev.outcome === "error" ? "dev-check-did-not-compile" :
				!judgePass && frozen.outcome === "pass" && dev.outcome === "fail" ? "false-pass-caught" :
				!judgePass && frozen.outcome === "pass" && dev.outcome === "pass" ? "false-pass-missed" :
				!judgePass && dev.outcome === "fail" ? "judge-fail-also-dev-fail" :
				!judgePass ? "judge-fail-dev-pass" : "judge-pass-dev-pass";
			rows.push({
				trial: armDir + "/" + c.task, arm, repeat: Number(repeat), task: c.task, judgePass,
				publicVerifiedInRun: typeof result.publicVerified === "boolean" ? result.publicVerified : null,
				frozenPublic: frozen.outcome, dev: dev.outcome, class: cls,
				firstMismatch: dev.outcome === "pass" ? undefined : dev.text.split(/\r?\n/).find(l => /^cycle \d+:/.test(l)) ?? dev.text.split(/\r?\n/)[0],
			});
		}
	}
	return rows;
}

export function summarize(rows: Row[]) {
	const count = (f: (r: Row) => boolean) => rows.filter(f).length;
	const falsePass = (r: Row) => !r.judgePass && r.frozenPublic === "pass";
	const byTask: Record<string, Record<string, number>> = {};
	for (const r of rows) { const t = (byTask[r.task] ??= {}); t[r.class] = (t[r.class] ?? 0) + 1; }
	return {
		trials: rows.length,
		judgePass: count(r => r.judgePass),
		judgePassWronglyRejected: count(r => r.judgePass && r.dev !== "pass"),
		frozenPublicPassJudgeFail: count(falsePass),
		falsePassesCaught: count(r => falsePass(r) && r.dev !== "pass"),
		falsePassesMissed: count(r => falsePass(r) && r.dev === "pass"),
		judgeFailAlsoFailingDev: count(r => !r.judgePass && r.dev !== "pass"),
		judgeFailPassingDev: count(r => !r.judgePass && r.dev === "pass"),
		byTask,
	};
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
	const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
	const [sweepArg = "runs/r6-20261210", outArg = "runs/e2-devchecks-replay", version = "v1"] = process.argv.slice(2);
	if (!hasIverilog()) { console.error("iverilog not found on PATH; replay skipped"); process.exit(2); }
	const sweep = path.resolve(root, sweepArg);
	if (!existsSync(sweep)) { console.error("sweep not found: " + sweep + " (local evidence, may be absent)"); process.exit(2); }
	const rows = replay(root, sweep, version);
	const summary = summarize(rows);
	const out = path.resolve(root, outArg);
	mkdirSync(out, { recursive: true });
	writeFileSync(path.join(out, "replay.json"), JSON.stringify({ sweep: sweepArg, version, summary, rows }, null, 2));
	const md = ["# E2 dev-check replay (" + version + ")", "", "```json", JSON.stringify({ ...summary, byTask: undefined }, null, 2), "```", "",
		"| trial | judge | frozen public | dev check | class | first dev mismatch |", "|---|---|---|---|---|---|",
		...rows.filter(r => !r.judgePass || r.dev !== "pass").map(r => `| ${r.trial} | ${r.judgePass ? "pass" : "fail"} | ${r.frozenPublic} | ${r.dev} | ${r.class} | ${r.firstMismatch ?? ""} |`)];
	writeFileSync(path.join(out, "replay.md"), md.join("\n") + "\n");
	console.log(JSON.stringify({ ...summary, byTask: undefined }, null, 2));
	console.log(rows.filter(r => r.class.startsWith("WRONGLY") || r.class.startsWith("false-pass")).map(r => `${r.trial}: ${r.class}`).join("\n"));
}
