import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { link, mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { hostname } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import type { ExecResult } from "../types.ts";

export interface FactoryJob {
	runId: string;
	stepId: string;
	round: number;
	revision: string;
}

async function optionalFile(file: string) {
	try { return await readFile(file, "utf8"); }
	catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		throw error;
	}
}

/** The detached launcher owns dispatch. A second launcher can only observe its claim. */
export async function runFactoryJob(store: string, job: FactoryJob, command: string, args: string[], cwd: string, timeoutMs: number, signal: AbortSignal): Promise<ExecResult> {
	const id = createHash("sha256").update(JSON.stringify([job.runId, job.stepId, job.round])).digest("hex");
	const dir = path.join(store, id);
	await mkdir(dir, { recursive: true });
	const intent = JSON.stringify({ ...job, host: hostname(), command, args, cwd, timeoutMs });
	const temp = path.join(dir, randomUUID());
	await writeFile(temp, intent, { flag: "wx" });
	try {
		await link(temp, path.join(dir, "intent.json"));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
	} finally { await unlink(temp); }
	if (await optionalFile(path.join(dir, "intent.json")) !== intent) throw new Error("Factory job inputs or execution host changed. Reconcile the saved job before retrying.");
	const resultPath = path.join(dir, "result.json");
	const claimPath = path.join(dir, "owner");
	if (!await optionalFile(resultPath) && await optionalFile(claimPath) === undefined) {
		signal.throwIfAborted();
		const resources = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
		const bundled = fileURLToPath(import.meta.url).endsWith("server-bundle.mjs");
		const launcher = resources && bundled ? path.join(resources, "bin", "factory-job.mjs")
			: fileURLToPath(new URL("../../bin/factory-job.mjs", import.meta.url));
		const child = spawn(process.execPath, [launcher, dir], { detached: true, windowsHide: true, stdio: "ignore", env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" } });
		await new Promise<void>((resolve, reject) => { child.once("spawn", resolve); child.once("error", reject); });
		child.unref();
	}
	const deadline = Date.now() + timeoutMs + 15_000;
	while (Date.now() < deadline) {
		const result = await optionalFile(resultPath);
		if (result) return JSON.parse(result) as ExecResult;
		if (signal.aborted) {
			await writeFile(path.join(dir, "cancel"), "");
			signal.throwIfAborted();
		}
		const pid = Number(await optionalFile(claimPath));
		if (pid > 0) {
			try { process.kill(pid, 0); }
			catch (error) {
				if ((error as NodeJS.ErrnoException).code === "ESRCH" && !await optionalFile(resultPath)) break;
			}
		}
		await delay(100);
	}
	throw new Error("Factory job outcome unknown. Inspect the saved job before running it again.");
}
