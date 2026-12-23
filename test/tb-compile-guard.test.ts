import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { sectionCompileRegression } from "../src/tools/tb_compile_guard.ts";
import type { Exec } from "../src/types.ts";

// TB-R4, Codex 10:30 review: only a syntax regression is refused; timeouts and a missing tool are inconclusive, the
// compiler's outputs stay out of the workspace, and a file changed on disk meanwhile is not judged.
const BEFORE = "module tb;\ninitial begin\n// ---- CHECKS BEGIN ----\ntick;\n// ---- CHECKS END ----\nend\nendmodule\n";
const AFTER = BEFORE.replace("tick;", "tick");
describe("sectionCompileRegression", () => {
	let workspace: string;
	beforeEach(async () => {
		workspace = await fs.mkdtemp(path.join(os.tmpdir(), "tb-r4-unit-"));
		await fs.writeFile(path.join(workspace, "tb.v"), BEFORE);
		await fs.writeFile(path.join(workspace, "dut.v"), "module dut; endmodule\n");
	});
	afterEach(() => fs.rm(workspace, { recursive: true, force: true }));
	const planned = { path: "tb.v", before: BEFORE, after: AFTER, isNew: false };
	const fake = (proposed: Partial<Awaited<ReturnType<Exec>>>, onProposed?: () => Promise<void>) => {
		const cwds: string[] = [];
		const exec: Exec = async (_program, args, opts) => {
			cwds.push(String(opts?.cwd));
			const isProposed = args.some((a) => a.includes(`${path.sep}proposed${path.sep}`));
			if (isProposed) await onProposed?.();
			return { code: 0, stdout: "", stderr: "", timedOut: false, notFound: false, ...(isProposed ? proposed : {}) };
		};
		return { exec, cwds };
	};
	const run = (exec: Exec, inputs: string[] | undefined = ["dut.v", "tb.v"]) => sectionCompileRegression({ workspace, commands: { compile: ["iverilog", "-o", "{out}", "{files}"], simulate: [] }, exec } as never, planned, inputs, false);

	it("refuses a syntax regression and compiles outside the workspace", async () => {
		const { exec, cwds } = fake({ code: 1, stderr: "tb.v:4: syntax error" });
		expect(await run(exec)).toContain("the bench as it is compiles, and with this change it does not");
		expect(cwds).toHaveLength(2);
		for (const cwd of cwds) expect(path.relative(workspace, cwd).startsWith("..")).toBe(true);
		expect((await fs.readdir(workspace)).sort()).toEqual(["dut.v", "tb.v"]);
	});
	it("treats a proposed timeout or a missing compiler as inconclusive", async () => {
		expect(await run(fake({ code: null, timedOut: true }).exec)).toBeUndefined();
		expect(await run(fake({ code: null, notFound: true }).exec)).toBeUndefined();
	});
	it("judges nothing without the bench's earlier inputs, or when the file changed on disk meanwhile", async () => {
		const unused = fake({ code: 1 });
		expect(await run(unused.exec, [])).toBeUndefined();
		expect(await run(unused.exec, ["dut.v"])).toBeUndefined();
		expect(unused.cwds).toHaveLength(0);
		const changed = fake({ code: 1 }, () => fs.writeFile(path.join(workspace, "tb.v"), BEFORE.replace("tick;", "tick; tick;")));
		expect(await run(changed.exec)).toBeUndefined();
	});
});
