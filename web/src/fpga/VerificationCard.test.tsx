import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { VerificationCheck } from "../../../src/shared/api.ts";
import { buildToolVerification } from "../../../src/fpga/evidence.ts";
import { ShowVerificationCards, VerificationCard } from "./VerificationCard.tsx";

describe("VerificationCard", () => {
	it("renders NOT VERIFIED, parsed slack and repro without inventing latency", () => {
		const summary = buildToolVerification(true, [
			{ tool: "compile", target: "rtl/a.sv", passed: true, output: "", command: "iverilog rtl/a.sv", ranBeforeLastEdit: false },
		], ["compile", "timing"], { changedFiles: ["rtl/a.sv"], checkpoint: "turn 1" });
		const html = renderToStaticMarkup(createElement(VerificationCard, { verification: summary }));
		expect(html).toContain("NOT VERIFIED");
		expect(html).toContain("Required timing: NOT RUN");
		expect(html).toContain("repro: iverilog rtl/a.sv");
		expect(html).toContain("checkpoint turn 1");
		expect(html).not.toContain("latency");
	});
});

describe("VerificationCard HLS and verdict", () => {
	it("renders the Work chat verdict in the evidence card", () => {
		const card = createElement(VerificationCard, {
			verification: { overall: "pass", checks: [], unverified: [], completion: "unverified" },
			turnStatus: { label: "Partly verified: simulation not run", tone: "warn" },
		});
		expect(renderToStaticMarkup(card)).toContain("Partly verified: simulation not run");
	});

	const hlsCheck: VerificationCheck = { stepId: "csynth", name: "csynth", kind: "synthesis", status: "fail", command: "v++", expectation: "success", ms: 0, firstFailure: "II 2 exceeds target 1", hls: { ii: 2, latencyCycles: 130, diagnostics: ["memory ports on array 'a' limit II to 2"] } };
	it("shows II, latency and the bottleneck explanation", () => {
		const html = renderToStaticMarkup(createElement(VerificationCard, { verification: { overall: "fail", checks: [hlsCheck], unverified: [] } }));
		expect(html).toContain("II 2, latency 130 cycles");
		expect(html).toContain("memory ports on array");
		expect(html).toContain("first failure: II 2 exceeds target 1");
	});
	it("renders nothing when the verification card setting is off", () => {
		const card = createElement(VerificationCard, { verification: { overall: "fail", checks: [], unverified: [], completion: "unverified" } });
		expect(renderToStaticMarkup(createElement(ShowVerificationCards.Provider, { value: false }, card))).toBe("");
		expect(renderToStaticMarkup(createElement(ShowVerificationCards.Provider, { value: true }, card))).toContain("NOT VERIFIED");
	});
	it("shows one verdict pill when a completion state exists", () => {
		const html = renderToStaticMarkup(createElement(VerificationCard, { verification: { overall: "pass", checks: [], unverified: [], completion: "unverified" } }));
		expect(html).toContain("NOT VERIFIED");
		expect(html).not.toContain(">PASS<");
	});
});
