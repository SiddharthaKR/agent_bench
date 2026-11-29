import { describe, expect, it } from "vitest";
import { evalTotals, pickProblems, evaluationSample } from "../web/eval-logic.ts";

describe("VerilogEval panel helpers", () => {
	it("selects a bounded stable sample across all tasks without research split choices", () => {
		expect(evaluationSample({ dev: ["z", "b"], heldout: ["a", "b"] }, 2)).toEqual(["a", "b"]);
		expect(evaluationSample({ dev: ["b"], heldout: ["a"] }, 0)).toEqual(["a"]);
	});
	it("picks problems for each choice", () => {
		const problems = { dev: ["b"], heldout: ["c", "a"] };
		expect(pickProblems(problems, "dev", [])).toEqual(["b"]);
		expect(pickProblems(problems, "heldout", [])).toEqual(["c", "a"]);
		expect(pickProblems(problems, "all", [])).toEqual(["a", "b", "c"]);
		expect(pickProblems(problems, "pick", ["c", "b"])).toEqual(["b", "c"]);
	});

	it("totals passes per judge", () => {
		const problem = (verdicts: Record<string, string>) => ({ key: "p", problem: "p", attempt: 1, status: "done" as const, verdicts, seconds: 1 });
		expect(evalTotals({ status: "done", folder: "", judges: [{ id: "h", name: "Harness" }, { id: "r", name: "Raw" }], problems: [problem({ h: "PASS", r: "MISMATCH" }), problem({ h: "PASS" })] }))
			.toEqual([{ id: "h", name: "Harness", pass: 2, judged: 2 }, { id: "r", name: "Raw", pass: 0, judged: 1 }]);
	});
});
