import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { consoleSummary, judgeSuite, logPathFor, namePattern, parseJunit, rerunPassed } from "../scripts/suite-gate.ts";

// Codex CR-13: the gate decides whether a frozen candidate may be measured. It must fail closed: an incomplete or
// inconsistent report, an abnormal exit, a failure it cannot read, or an error outside tests stops qualification.
// The fixtures under test/fixtures/suite-gate are real vitest 3.2 output (JUnit report and console log) from probe tests:
// a timeout with a pass and a skip; that plus a slow assertion and a collection error; that plus an unhandled error.
const fixturePath = (name: string) => fileURLToPath(new URL(`./fixtures/suite-gate/${name}`, import.meta.url));
const real = (name: string) => [readFileSync(fixturePath(`${name}.junit.xml`), "utf8"), readFileSync(fixturePath(`${name}.log`), "utf8")] as const;

const report = (...cases: string[]) => {
	const failed = cases.filter((c) => /<(?:failure|error)\b/.test(c)).length;
	return `<?xml version="1.0" encoding="UTF-8" ?>\n<testsuites name="vitest tests" tests="${cases.length}" failures="${failed}" errors="0" time="1">\n<testsuite name="x" tests="${cases.length}" failures="${failed}" errors="0" skipped="0" time="1">\n${cases.join("\n")}\n</testsuite>\n</testsuites>\n`;
};
const log = (failed: number, total: number, extra = "") => ` Test Files  1 passed (1)\n      Tests  ${failed ? `${failed} failed | ` : ""}${total - failed} passed (${total})\n${extra}`;
const ok = `<testcase classname="test/a.test.ts" name="a passes" time="0.01">\n</testcase>`;
const timeout = `<testcase classname="test/b.test.ts" name="outer (x) &gt; slow &gt; one" time="30.0">\n<failure message="Test timed out in 30000ms.\nIf this is a long-running test, pass a timeout value as the last argument." type="Error">\nError: Test timed out in 30000ms.\n</failure>\n</testcase>`;
const reversed = `<testcase name="c fails slowly" time="70.0" classname="test/c.test.ts">\n<failure type="AssertionError" message="expected 1 to be 2">\n</failure>\n</testcase>`;

describe("suite gate", () => {
	it("reads cases and failure messages from a real vitest report, in any attribute order", () => {
		const [xml] = real("timeouts-only");
		expect(parseJunit(xml)).toEqual([
			{ file: "test/zz-probe-a.test.ts", name: "probe > passes" },
			{ file: "test/zz-probe-a.test.ts", name: "probe > nested > times out", failure: expect.stringMatching(/^Test timed out in 100ms\./), failures: [expect.stringMatching(/^Test timed out in 100ms\./)] },
			{ file: "test/zz-probe-a.test.ts", name: "probe > skipped" },
		]);
		expect(parseJunit(report(reversed))).toEqual([{ file: "test/c.test.ts", name: "c fails slowly", failure: "expected 1 to be 2", failures: ["expected 1 to be 2"] }]);
	});

	it("reads vitest's console summary", () => {
		expect(consoleSummary(real("timeouts-only")[1])).toEqual({ failed: 1, total: 3, errors: false });
		expect(consoleSummary(real("unhandled")[1])).toEqual({ failed: 1, total: 5, errors: true });
		expect(consoleSummary("RUN v3.2.7\n ✓ test/a.test.ts\n")).toBeUndefined();
	});

	it("passes a clean run, and asks for isolated reruns only when every failure is a reported timeout", () => {
		expect(judgeSuite(report(ok), 0)).toEqual({ state: "pass", reruns: [], problems: [] });
		expect(judgeSuite(report(ok), 0, log(0, 1))).toEqual({ state: "pass", reruns: [], problems: [] });
		const [xml, console] = real("timeouts-only");
		expect(judgeSuite(xml, 1, console)).toEqual({ state: "timeouts", reruns: [{ file: "test/zz-probe-a.test.ts", test: "probe > nested > times out" }], problems: [] });
	});

	it("stops on a slow assertion failure or a collection error next to a timeout (real output)", () => {
		const [xml, console] = real("mixed");
		const verdict = judgeSuite(xml, 1, console);
		expect(verdict.state).toBe("fail");
		expect(verdict.problems).toEqual([
			"test/zz-probe-b.test.ts > asserts slowly: expected 1 to be 2 // Object.is equality",
			expect.stringMatching(/^test\/zz-probe-c\.test\.ts did not run: Cannot find module/),
		]);
	});

	it("stops on an unhandled error the report does not show, even when the only failed case is a timeout (real output)", () => {
		const [xml, console] = real("unhandled");
		expect(parseJunit(xml).filter((c) => c.failure).map((c) => c.name)).toEqual(["probe > nested > times out"]);
		expect(judgeSuite(xml, 1, console)).toMatchObject({ state: "fail", problems: ["the console log reports errors outside tests (unhandled errors)"] });
		// Without the console log a failed run cannot rule this out.
		expect(judgeSuite(xml, 1)).toMatchObject({ state: "fail", problems: ["a failed run needs its console log to rule out errors outside tests"] });
	});

	// chain-6 (8eb11ca): two timed-out cases also carried an EBUSY cleanup failure. Codex reviews 9-10 (CR-13): a case is
	// rerun only when every failure in it is a reported timeout; any other failure stops the gate, in either order.
	it("reruns a case only when all of its failures are timeouts, and stops on any other failure in either order", () => {
		const fail = (message: string) => `<failure message="${message}" type="Error">\nError\n</failure>`;
		const timedOut = "Test timed out in 180000ms.\nIf this is a long-running test, pass a timeout value as the last argument or configure it globally with &quot;testTimeout&quot;.";
		const hookTimedOut = "Hook timed out in 10000ms.\nIf this is a long-running hook, pass a timeout value.";
		const busy = "EBUSY: resource busy or locked, rmdir &apos;C:\\tmp\\starters-no-examples-4lBQYX&apos;";
		const kase = (...failures: string[]) => `<testcase classname="test/starters.test.ts" name="FPGA skills &gt; app builds in a temporary copy" time="180.1">\n${failures.join("\n")}\n</testcase>`;
		// Pure timeouts, also a test and its hook: rerun alone.
		expect(judgeSuite(report(ok, kase(fail(timedOut))), 1, log(1, 2))).toEqual({ state: "timeouts", reruns: [{ file: "test/starters.test.ts", test: "FPGA skills > app builds in a temporary copy" }], problems: [] });
		expect(judgeSuite(report(ok, kase(fail(timedOut), fail(hookTimedOut))), 1, log(1, 2)).state).toBe("timeouts");
		// A timeout with an unrelated cleanup error (the real chain-6 case), or an assertion, in either order: stop.
		for (const failures of [[timedOut, busy], [busy, timedOut], [timedOut, "expected 1 to be 2"], ["expected 1 to be 2", timedOut]]) {
			const verdict = judgeSuite(report(ok, kase(...failures.map(fail))), 1, log(1, 2));
			expect(verdict.state, failures.join(" + ")).toBe("fail");
			expect(verdict.reruns).toEqual([]);
			expect(verdict.problems.join("\n"), failures.join(" + ")).toMatch(/EBUSY|expected 1 to be 2/);
		}
		// Every failure message is read, in order.
		expect(parseJunit(report(kase(fail(timedOut), fail(busy))))[0]!.failures).toEqual([expect.stringMatching(/^Test timed out/), expect.stringMatching(/^EBUSY/)]);
		// More failed cases than the totals say still stops it.
		expect(judgeSuite(report(ok, kase(fail(timedOut))).replace(/ failures="1"/g, ' failures="0"'), 1, log(1, 2)).state).toBe("fail");
	});

	it("stops on an incomplete or inconsistent report", () => {
		const [xml, console] = real("timeouts-only");
		// A root opening tag alone, with exit 0.
		expect(judgeSuite(`<?xml version="1.0"?>\n<testsuites name="vitest tests">`, 0).state).toBe("fail");
		expect(judgeSuite(`<testsuites name="vitest tests">\n</testsuites>`, 0).problems).toEqual(["the report has no test, failure and error totals"]);
		// Truncated right after the timeout: no later cases, no closing tags.
		const truncated = xml.slice(0, xml.indexOf("</testcase>", xml.indexOf("timed out")) + "</testcase>".length);
		expect(judgeSuite(truncated, 1, console)).toEqual({ state: "fail", reruns: [], problems: ["the report is incomplete (no closing </testsuites>)"] });
		// Totals that disagree with the cases.
		expect(judgeSuite(xml.replace(/ failures="1"/g, ' failures="2"'), 1, console).state).toBe("fail");
		expect(judgeSuite(report(ok, timeout).replace(/tests="2"/, 'tests="5"'), 1, log(1, 2)).state).toBe("fail");
		// A second failure with reversed attributes is still read and still stops the gate.
		expect(judgeSuite(report(timeout, reversed), 1, log(2, 2))).toMatchObject({ state: "fail", problems: ["test/c.test.ts > c fails slowly: expected 1 to be 2"] });
		// A test case the reader cannot parse is counted, not skipped.
		const broken = report(timeout, ok).replace(`name="a passes" time="0.01">\n</testcase>`, `name="a passes">`);
		expect(judgeSuite(broken, 1, log(1, 2)).state).toBe("fail");
		// A console summary that disagrees with the report, or none at all.
		expect(judgeSuite(xml, 1, log(2, 3)).state).toBe("fail");
		expect(judgeSuite(xml, 1, "RUN v3.2.7\n").problems).toContain("the console log has no final Tests summary (the run did not finish)");
	});

	it("stops on an abnormal exit, an empty failure list or a missing report", () => {
		const [xml, console] = real("timeouts-only");
		for (const code of [2, 134, 139, -1, 3221225477, Number.NaN]) expect(judgeSuite(xml, code, console).problems).toContain(`abnormal exit ${code}`);
		expect(judgeSuite(report(ok), 1, log(0, 1)).problems).toContain("exit 1 with no failed test in the report (crash or unknown result)");
		expect(judgeSuite(report(ok, timeout), 0).problems).toContain("exit 0 but the report records failures");
		expect(judgeSuite(undefined, 1).state).toBe("fail");
		expect(judgeSuite("", 0).state).toBe("fail");
	});

	it("accepts an isolated rerun only when exactly one test ran and passed with no other error", () => {
		expect(rerunPassed(0, " Test Files  1 passed (1)\n      Tests  1 passed | 4 skipped (5)\n")).toBe(true);
		expect(rerunPassed(0, " Test Files  1 passed (1)\n      Tests  2 passed (2)\n")).toBe(false);
		expect(rerunPassed(1, " Test Files  1 failed (1)\n      Tests  1 failed (1)\n")).toBe(false);
		expect(rerunPassed(0, " Test Files  1 passed (1)\n      Tests  1 passed (1)\n     Errors  1 error\n")).toBe(false);
		expect(rerunPassed(0, " Test Files  no tests\n")).toBe(false);
	});

	it("finds the console log beside a .junit.xml report unless one is named", () => {
		const reportPath = fixturePath("unhandled.junit.xml");
		expect(logPathFor(reportPath, [])).toBe(fixturePath("unhandled.log"));
		expect(logPathFor(reportPath, ["--log", "other.log"])).toBe("other.log");
		expect(logPathFor(fixturePath("absent.junit.xml"), [])).toBeUndefined();
	});

	it("matches a nested name whether a level separator is a space or ' > '", () => {
		const re = new RegExp(namePattern("outer (x) > inner > slow > one"));
		expect(re.test("outer (x) inner slow > one")).toBe(true);
		expect(re.test("outer (x) inner slow one")).toBe(true);
		expect(re.test("outer (x) inner slow > two")).toBe(false);
	});
});
