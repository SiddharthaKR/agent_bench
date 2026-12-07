import { spawn } from "node:child_process";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

const dir = process.argv[2];
const job = JSON.parse(readFileSync(path.join(dir, "intent.json"), "utf8"));
try { writeFileSync(path.join(dir, "owner"), String(process.pid), { flag: "wx" }); }
catch (error) { if (error.code === "EEXIST") process.exit(0); throw error; }
const result = { code: null, stdout: "", stderr: "", timedOut: false, notFound: false };
const child = spawn(job.command, job.args, { cwd: job.cwd, windowsHide: true, detached: process.platform !== "win32", stdio: ["ignore", "pipe", "pipe"] });
for (const channel of ["stdout", "stderr"]) {
	child[channel].setEncoding("utf8");
	child[channel].on("data", data => { result[channel] = (result[channel] + data).slice(-200_000); });
}
child.on("error", error => { result.stderr = error.message; result.notFound = error.code === "ENOENT"; });
const started = Date.now();
const timer = setInterval(() => {
	result.timedOut = Date.now() - started >= job.timeoutMs;
	if (!result.timedOut && !existsSync(path.join(dir, "cancel"))) return;
	clearInterval(timer);
	if (child.pid) {
		if (process.platform === "win32") spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" }).on("error", () => child.kill());
		else { try { process.kill(-child.pid, "SIGKILL"); } catch { child.kill(); } }
	}
}, 100);
child.on("close", code => {
	clearInterval(timer);
	result.code = code;
	writeFileSync(path.join(dir, "result.tmp"), JSON.stringify(result));
	renameSync(path.join(dir, "result.tmp"), path.join(dir, "result.json"));
});
