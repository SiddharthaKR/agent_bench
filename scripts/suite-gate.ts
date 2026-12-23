// Daily H0 suite gate (Codex CR-13): whether a frozen candidate may be measured, judged from vitest's JUnit report and
// its console summary only. Durations never decide an outcome, and anything the gate cannot account for stops it.
// Usage: npx tsx scripts/suite-gate.ts <junit.xml> <suite exit code> [--log <console log>] [--rerun]
// Without --log, a report named <x>.junit.xml uses <x>.log beside it when that file exists.
// Exit 0 only when the report is complete and consistent, and the suite passed, or every failure was a reported timeout
// and each passed alone at this revision. (vitest's JSON report replaces a timeout's message with STACK_TRACE_ERROR, so
// JUnit is the structured source that keeps it; unhandled errors appear only in the console summary.)
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/** One test case; `failures` holds every failure or error message in it, in order, and `failure` the first. */
export interface SuiteCase { file: string; name: string; failure?: string; failures?: string[] }
export interface SuiteVerdict { state: "pass" | "timeouts" | "fail"; reruns: { file: string; test: string }[]; problems: string[] }

const decode = (text: string) => text.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");

/** An element's attributes, in any order. */
function attributes(tag: string): Record<string, string> {
	const out: Record<string, string> = {};
	for (const m of tag.matchAll(/([\w:-]+)="([^"]*)"/g)) out[m[1]!] = decode(m[2]!);
	return out;
}

const TESTCASE = /<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g;

/** The test cases of a vitest JUnit report, with each failure's or error's message. */
export function parseJunit(xml: string): SuiteCase[] {
	const cases: SuiteCase[] = [];
	for (const m of xml.matchAll(TESTCASE)) {
		const a = attributes(m[1]!);
		const failures = [...(m[2] ?? "").matchAll(/<(?:failure|error)\b([^>]*?)\/?>/g)].map((f) => attributes(f[1]!).message ?? "failed without a message");
		cases.push({ file: a.classname ?? "", name: a.name ?? "", ...(failures.length ? { failure: failures[0]!, failures } : {}) });
	}
	return cases;
}

const count = (text: string | undefined) => (text !== undefined && /^\d+$/.test(text) ? Number(text) : undefined);

/** Whether the report is one whole, self-consistent vitest JUnit document; each inconsistency is a problem. */
export function reportProblems(xml: string): string[] {
	const body = xml.trim();
	const root = /<testsuites\b([^>]*)>/.exec(body);
	if (!root) return ["no structured test report"];
	if (!body.endsWith("</testsuites>")) return ["the report is incomplete (no closing </testsuites>)"];
	const top = attributes(root[1]!);
	const [tests, failures, errors] = [count(top.tests), count(top.failures), count(top.errors)];
	if (tests === undefined || failures === undefined || errors === undefined) return ["the report has no test, failure and error totals"];
	const problems: string[] = [];
	const opened = body.match(/<testcase\b/g)?.length ?? 0;
	const cases = parseJunit(body);
	if (cases.length !== opened) problems.push(`${opened - cases.length} test case(s) could not be read`);
	if (cases.some((c) => !c.file || !c.name)) problems.push("a test case has no file or name");
	if (cases.length !== tests) problems.push(`the report lists ${cases.length} test case(s) but totals ${tests}`);
	const failed = cases.filter((c) => c.failure !== undefined).length;
	const failureTags = body.match(/<(?:failure|error)\b/g)?.length ?? 0;
	// One case may carry several failure elements (a timeout, then its cleanup's error); every failed case has at least one.
	if (failed !== failures + errors || failureTags < failed) problems.push(`the report records ${failed} failed case(s) and ${failureTags} failure element(s) but totals ${failures + errors}`);
	let suiteTests = 0;
	for (const m of body.matchAll(/<testsuite\b([^>]*)>/g)) suiteTests += count(attributes(m[1]!).tests) ?? Number.NaN;
	if (suiteTests !== tests) problems.push(`the test suites total ${suiteTests} test(s) but the report totals ${tests}`);
	return problems;
}

/** vitest's console summary: the last Tests line's counts and whether errors outside tests were reported. */
export function consoleSummary(log: string): { failed: number; total: number; errors: boolean } | undefined {
	const text = log.replace(/\x1b\[[0-9;]*m/g, "");
	const tests = [...text.matchAll(/^\s*Tests\s+(.*)\((\d+)\)\s*$/gm)].at(-1);
	if (!tests) return undefined;
	const failed = Number(/(\d+) failed/.exec(tests[1]!)?.[1] ?? 0);
	return { failed, total: Number(tests[2]), errors: /^\s*Errors\s+\d+ errors?/m.test(text) || /Unhandled (?:Errors?|Rejection)/.test(text) };
}

/** vitest's own timeout message; nothing else counts as a timeout. */
const TIMED_OUT = /^(?:Test|Hook) timed out in \d+ms\./;

export function judgeSuite(xml: string | undefined, exitCode: number, log?: string): SuiteVerdict {
	if (xml === undefined) return { state: "fail", reruns: [], problems: ["no structured test report"] };
	const problems = reportProblems(xml);
	if (problems.length) return { state: "fail", reruns: [], problems };
	const reruns: SuiteVerdict["reruns"] = [];
	const cases = parseJunit(xml);
	for (const c of cases) {
		if (c.failure === undefined) continue;
		// A case named after its own file is the file failing to load or collect: it ran no test.
		if (c.name === c.file) problems.push(`${c.file} did not run: ${c.failure.split("\n")[0]}`);
		else {
			// Codex reviews 9-10: only a case whose every failure is a reported timeout may be rerun; a cleanup error or an
			// assertion next to a timeout, in either order, stops the gate.
			const other = (c.failures ?? [c.failure]).find((message) => !TIMED_OUT.test(message));
			if (other === undefined) reruns.push({ file: c.file, test: c.name });
			else problems.push(`${c.file} > ${c.name}: ${other.split("\n")[0]}`);
		}
	}
	const failed = cases.filter((c) => c.failure !== undefined).length;
	// vitest exits 0 or 1; any other code is a crash, a signal or a runner that never finished.
	if (exitCode !== 0 && exitCode !== 1) problems.push(`abnormal exit ${exitCode}`);
	if (exitCode === 1 && !failed) problems.push("exit 1 with no failed test in the report (crash or unknown result)");
	if (exitCode === 0 && failed) problems.push("exit 0 but the report records failures");
	if (log !== undefined) {
		const summary = consoleSummary(log);
		// The console counts tests only; the report adds one case per file that failed to load.
		const tests = cases.filter((c) => c.name !== c.file);
		const testsFailed = tests.filter((c) => c.failure !== undefined).length;
		if (!summary) problems.push("the console log has no final Tests summary (the run did not finish)");
		else {
			if (summary.errors) problems.push("the console log reports errors outside tests (unhandled errors)");
			if (summary.total !== tests.length || summary.failed !== testsFailed) problems.push(`the console summary (${summary.failed} failed of ${summary.total}) does not match the report (${testsFailed} of ${tests.length})`);
		}
	} else if (exitCode !== 0) {
		// Unhandled errors make vitest exit 1 with no failed case in the report; only the console shows them.
		problems.push("a failed run needs its console log to rule out errors outside tests");
	}
	if (problems.length) return { state: "fail", reruns, problems };
	return { state: reruns.length ? "timeouts" : "pass", reruns, problems };
}

/** A -t pattern for one JUnit name: vitest matches levels joined by spaces, JUnit joins them with " > ". */
export function namePattern(junitName: string): string {
	return `^${junitName.split(" > ").map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("(?: | > )")}$`;
}

/** Whether an isolated rerun ran exactly one test, which passed, with no other error. */
export function rerunPassed(status: number | null, output: string): boolean {
	const summary = consoleSummary(output);
	return status === 0 && summary !== undefined && !summary.errors && summary.failed === 0 && /^\s*Tests\s+1 passed(?:\s*\|\s*\d+ skipped)?\s*\(/m.test(output.replace(/\x1b\[[0-9;]*m/g, ""));
}

/** The console log for a report: --log, else <x>.log beside <x>.junit.xml when it exists. */
export function logPathFor(reportPath: string, argv: string[]): string | undefined {
	const i = argv.indexOf("--log");
	if (i >= 0) return argv[i + 1] ?? "";
	const sibling = reportPath.replace(/\.junit\.xml$/i, ".log");
	return sibling !== reportPath && existsSync(sibling) ? sibling : undefined;
}

function main(argv: string[]): number {
	const [reportPath, exitText] = argv;
	const xml = reportPath && existsSync(reportPath) ? readFileSync(reportPath, "utf8") : undefined;
	const logPath = reportPath ? logPathFor(reportPath, argv) : undefined;
	const log = logPath && existsSync(logPath) ? readFileSync(logPath, "utf8") : undefined;
	const exitCode = /^-?\d+$/.test(exitText ?? "") ? Number(exitText) : Number.NaN;
	const verdict = judgeSuite(xml, exitCode, log);
	if (logPath !== undefined && log === undefined) verdict.state = "fail", verdict.problems.push(`console log ${logPath} not found`);
	console.log(`suite verdict: ${verdict.state}${log !== undefined ? ` (console log ${logPath})` : ""}`);
	for (const p of verdict.problems) console.log(`  problem: ${p}`);
	for (const r of verdict.reruns) console.log(`  timeout: ${r.file} > ${r.test}`);
	if (verdict.state === "pass") return 0;
	if (verdict.state === "fail" || !argv.includes("--rerun")) return 1;
	const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
	let allPassed = true;
	for (const { file, test } of verdict.reruns) {
		// Same revision, alone, with the repository's own runner and limits; exactly one test must run and pass.
		const run = spawnSync(process.execPath, [path.join(root, "scripts", "test-windows.mjs"), file, "-t", namePattern(test)], { cwd: root, encoding: "utf8", windowsHide: true });
		const passed = rerunPassed(run.status, `${run.stdout}\n${run.stderr}`);
		console.log(`  rerun alone: ${passed ? "passed" : "FAILED"} ${file} > ${test}`);
		allPassed &&= passed;
	}
	return allPassed ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = main(process.argv.slice(2));
