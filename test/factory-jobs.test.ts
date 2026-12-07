import { mkdtemp, readFile, rm } from "node:fs/promises";
import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { expect, test } from "vitest";
import { runFactoryJob } from "../src/factory/jobs.ts";

test("concurrent and resumed observers share a single external job result", async () => {
	const folder = await mkdtemp(path.join(os.tmpdir(), "factory-job-"));
	const job = { runId: "run", stepId: "build", round: 1, revision: "original" };
	const args = ["-e", "require('node:fs').appendFileSync('count.txt', '1'); console.log('built')"];
	const invoke = (revision = job.revision) => runFactoryJob(path.join(folder, "jobs"), { ...job, revision }, process.execPath, args, folder, 5000, new AbortController().signal);
	try {
		const results = await Promise.all([invoke(), invoke()]);
		expect(results.map(result => result.stdout.trim())).toEqual(["built", "built"]);
		expect((await invoke()).code).toBe(0);
		await expect(invoke("changed")).rejects.toThrow("inputs or execution host changed");
		expect(await readFile(path.join(folder, "count.txt"), "utf8")).toBe("1");
	} finally {
		await rm(folder, { recursive: true, force: true });
	}
}, 15000);

test("a detached command survives the workflow process and is recovered on resume", async () => {
	const folder = await mkdtemp(path.join(os.tmpdir(), "factory-restart-"));
	const job = { runId: "restart", stepId: "build", round: 1, revision: "rev" };
	const store = path.join(folder, "jobs");
	const args = ["-e", "const fs=require('node:fs'); fs.appendFileSync('started','1'); setTimeout(() => console.log('build finished'),1000)"];
	const module = pathToFileURL(path.resolve("src/factory/jobs.ts")).href;
	const invocation = [store, job, process.execPath, args, folder, 8000];
	const code = `import {runFactoryJob} from ${JSON.stringify(module)}; await runFactoryJob(...${JSON.stringify(invocation)}, new AbortController().signal);`;
	const runner = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", code], { stdio: "ignore", windowsHide: true });
	const closed = new Promise(resolve => { runner.once("close", resolve); runner.once("error", resolve); });
	try {
		let started: string | undefined;
		for (let tries = 0; tries < 70 && !started; tries++) {
			started = await readFile(path.join(folder, "started"), "utf8").catch(() => undefined);
			if (!started) await delay(50);
		}
		expect(started).toBe("1");
		runner.kill();
		await closed;
		const result = await runFactoryJob(store, job, process.execPath, args, folder, 8000, new AbortController().signal);
		expect(result.stdout.trim()).toBe("build finished");
		expect(await readFile(path.join(folder, "started"), "utf8")).toBe("1");
	} finally {
		runner.kill();
		await closed;
		await rm(folder, { recursive: true, force: true });
	}
}, 15000);
