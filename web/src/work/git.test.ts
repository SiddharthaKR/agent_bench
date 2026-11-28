import { describe, expect, it } from "vitest";
import { classifyDiffLine, parseUnifiedDiff } from "./git.ts";

describe("git diff line classifier", () => {
	it("classifies meta, hunk, add, del, and context lines", () => {
		expect(classifyDiffLine("diff --git a/x.v b/x.v").kind).toBe("meta");
		expect(classifyDiffLine("--- a/x.v").kind).toBe("meta");
		expect(classifyDiffLine("+++ b/x.v").kind).toBe("meta");
		expect(classifyDiffLine("@@ -1,2 +1,3 @@").kind).toBe("hunk");
		expect(classifyDiffLine("+wire a;").kind).toBe("add");
		expect(classifyDiffLine("-wire b;").kind).toBe("del");
		expect(classifyDiffLine(" module top;").kind).toBe("context");
	});

	it("parses a unified diff into classified lines", () => {
		const lines = parseUnifiedDiff("--- a/x.v\n+++ b/x.v\n@@ -1 +1 @@\n-old\n+new\n");
		expect(lines.map((l) => l.kind)).toEqual(["meta", "meta", "hunk", "del", "add"]);
	});
});
