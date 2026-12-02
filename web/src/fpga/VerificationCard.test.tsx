import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { buildToolVerification } from "../../../src/fpga/evidence.ts";
import { VerificationCard } from "./VerificationCard.tsx";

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
