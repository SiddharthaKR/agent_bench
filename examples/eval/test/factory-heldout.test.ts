import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it, vi } from "vitest";
import { withIcarusOnPath } from "../../../desktop/icarus-path.mjs";
import { runProjectTask } from "../src/project-tasks.ts";

const env = withIcarusOnPath();
const hasSimulator = spawnSync("iverilog", ["-V"], { env }).status === 0;

it.skipIf(!hasSimulator)("keeps the separate evaluation judge outside the solver workspace and detects the handshake repair", async () => {
	const parent = await mkdtemp(join(tmpdir(), "factory-heldout-"));
	const taskDir = resolve("examples/eval/tasks/factory/stream-counter");
	const source = resolve("examples/factory/stream-counter");
	const pathKey = Object.keys(env).find(key => key.toLowerCase() === "path")!;
	vi.stubEnv(pathKey, env[pathKey]);
	try {
		const initial = await runProjectTask({ taskDir, source, folder: join(parent, "initial") }, async () => {});
		expect(initial.verdict).toBe("FAIL");
		const fixed = await runProjectTask({ taskDir, source, folder: join(parent, "fixed") }, async (workspace, _prompt, task, check) => {
			await expect(readFile(join(workspace, "check", "tb.sv"), "utf8")).rejects.toMatchObject({ code: "ENOENT" });
			await expect(readFile(join(workspace, "checks", "contract_tb.sv"), "utf8")).resolves.toContain("FACTORY_CONTRACT_PASS");
			expect((await check()).ok).toBe(false);
			const rtl = join(workspace, task.files[0]!);
			const original = await readFile(rtl, "utf8");
			await writeFile(rtl, original.replace("if (valid)", "if (valid && ready)"));
			expect((await check()).ok).toBe(true);
		});
		expect(fixed.verdict).toBe("PASS");
	} finally {
		vi.unstubAllEnvs();
		await rm(parent, { recursive: true, force: true });
	}
});
