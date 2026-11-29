import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readAgentDetail } from "../src/agent-store.ts";
import { pickTools } from "../src/tools/index.ts";
import { HostManager } from "../src/tools/hosts/manager.ts";
import type { Exec, ExecResult, ToolContext } from "../src/types.ts";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
	const dir = await mkdtemp(path.join(os.tmpdir(), "ab-hosts-tools-"));
	tempDirs.push(dir);
	return dir;
}

afterEach(async () => {
	while (tempDirs.length > 0) {
		await rm(tempDirs.pop()!, { recursive: true, force: true });
	}
});

type CallLog = { command: string; args: string[] };

function makeFakeExec(handler: (command: string, args: string[], calls: CallLog[]) => ExecResult | Promise<ExecResult>): { exec: Exec; calls: CallLog[] } {
	const calls: CallLog[] = [];
	const exec: Exec = async (command, args) => {
		calls.push({ command, args });
		return handler(command, args, calls);
	};
	return { exec, calls };
}

function makeCtx(workspace: string, exec: Exec, extra?: Record<string, unknown>): ToolContext {
	return {
		workspace,
		exec,
		commands: { compile: [], simulate: [] },
		hosts: {
			srvA: { ssh: "lab-a", role: "sender" },
			local: { role: "dut" },
		},
		...extra,
	} as ToolContext;
}

describe("host tools", () => {
	it("host_run runs via ssh for remote hosts and locally for hosts without ssh", async () => {
		const ws = await makeTempDir();
		const { exec, calls } = makeFakeExec((cmd, args) => {
			if (cmd === "ssh") return { code: 0, stdout: "64 bytes from 10.0.0.2\n", stderr: "", timedOut: false, notFound: false };
			return { code: 0, stdout: "local ok\n", stderr: "", timedOut: false, notFound: false };
		});
		const [hostRun] = pickTools(["host_run"]);
		const ctx = makeCtx(ws, exec);

		const r1 = await hostRun!.run({ host: "srvA", cmd: "ping -c 1 10.0.0.2" }, ctx);
		expect(r1.ok).toBe(true);
		expect(r1.text).toContain("64 bytes from 10.0.0.2");
		expect(calls[0]!.command).toBe("ssh");
		expect(calls[0]!.args).toContain("lab-a");

		const r2 = await hostRun!.run({ host: "local", cmd: "uptime" }, ctx);
		expect(r2.ok).toBe(true);
		expect(r2.text).toContain("local ok");
		expect(calls[1]!.command).not.toBe("ssh");

		const rBad = await hostRun!.run({ host: "missing", cmd: "uptime" }, ctx);
		expect(rBad.ok).toBe(false);
		expect(rBad.text).toContain("Unknown host");
	});

	it("host_run always refuses dangerous commands and trims long output", async () => {
		const ws = await makeTempDir();
		const longOut = Array.from({ length: 120 }, (_, i) => `line ${i + 1}`).join("\n");
		const { exec } = makeFakeExec(() => ({ code: 0, stdout: longOut, stderr: "", timedOut: false, notFound: false }));
		const [hostRun] = pickTools(["host_run"]);
		const ctx = makeCtx(ws, exec);

		const denied = await hostRun!.run({ host: "srvA", cmd: "reboot" }, ctx);
		expect(denied.ok).toBe(false);
		expect(denied.text).toMatch(/refused|blocked/i);

		const trimmed = await hostRun!.run({ host: "srvA", cmd: "cat /var/log/syslog" }, ctx);
		expect(trimmed.ok).toBe(true);
		expect(trimmed.text).toContain("showing the last 80 of 120 lines");
		expect(trimmed.text).toContain("line 120");
	});

	it("host_start prefers tmux, falls back to screen then nohup, and waits for ready", async () => {
		const ws = await makeTempDir();
		let logPolls = 0;
		const { exec, calls } = makeFakeExec((cmd, args) => {
			const script = args[args.length - 1] ?? "";
			if (cmd === "ssh" && script.includes("command -v tmux")) {
				return { code: 0, stdout: "BACKEND=tmux\n", stderr: "", timedOut: false, notFound: false };
			}
			if (cmd === "ssh" && script.includes("tail -n")) {
				logPolls++;
				return {
					code: 0,
					stdout: logPolls >= 2 ? "Server listening on 5201\n" : "Starting...\n",
					stderr: "",
					timedOut: false,
					notFound: false,
				};
			}
			if (cmd === "ssh" && script.includes("__ALIVE__")) {
				return { code: 0, stdout: "ALIVE\n", stderr: "", timedOut: false, notFound: false };
			}
			return { code: 0, stdout: "", stderr: "", timedOut: false, notFound: false };
		});
		const [hostStart, hostLogs, hostSend, hostStop] = pickTools(["host_start", "host_logs", "host_send", "host_stop"]);
		const ctx = makeCtx(ws, exec);

		const started = await hostStart!.run({ host: "srvA", cmd: "iperf3 -s", name: "iperf-srv", ready: "listening" }, ctx);
		expect(started.ok).toBe(true);
		expect(started.text).toContain("tmux");
		expect(calls.some((c) => (c.args[c.args.length - 1] ?? "").includes(".agentbench/proc/iperf-srv.log"))).toBe(true);

		const logs = await hostLogs!.run({ name: "iperf-srv", lines: 20 }, ctx);
		expect(logs.ok).toBe(true);
		expect(logs.text).toContain("Server listening on 5201");

		const sent = await hostSend!.run({ name: "iperf-srv", text: "status" }, ctx);
		expect(sent.ok).toBe(true);
		expect(calls.some((c) => (c.args[c.args.length - 1] ?? "").includes("tmux send-keys"))).toBe(true);

		const stopped = await hostStop!.run({ name: "iperf-srv" }, ctx);
		expect(stopped.ok).toBe(true);
		expect(calls.some((c) => (c.args[c.args.length - 1] ?? "").includes("tmux kill-session"))).toBe(true);
	});

	it("host_send refuses with a clear line for nohup processes", async () => {
		const ws = await makeTempDir();
		const { exec } = makeFakeExec((_cmd, args) => {
			const script = args[args.length - 1] ?? "";
			if (script.includes("command -v tmux")) {
				return { code: 0, stdout: "BACKEND=nohup\n", stderr: "", timedOut: false, notFound: false };
			}
			return { code: 0, stdout: "", stderr: "", timedOut: false, notFound: false };
		});
		const [hostStart, hostSend] = pickTools(["host_start", "host_send"]);
		const ctx = makeCtx(ws, exec);

		const started = await hostStart!.run({ host: "srvA", cmd: "iperf3 -s", name: "bg-proc" }, ctx);
		expect(started.ok).toBe(true);
		expect(started.text).toContain("nohup");

		const sent = await hostSend!.run({ name: "bg-proc", text: "hello" }, ctx);
		expect(sent.ok).toBe(false);
		expect(sent.text).toMatch(/nohup/i);
	});

	it("host_wait reports whether text matched or process exited", async () => {
		const ws = await makeTempDir();
		let poll = 0;
		const { exec } = makeFakeExec((_cmd, args) => {
			const script = args[args.length - 1] ?? "";
			if (script.includes("command -v tmux")) {
				return { code: 0, stdout: "BACKEND=tmux\n", stderr: "", timedOut: false, notFound: false };
			}
			if (script.includes("__ALIVE__")) {
				poll++;
				return { code: 0, stdout: poll >= 2 ? "DEAD\n" : "ALIVE\n", stderr: "", timedOut: false, notFound: false };
			}
			return { code: 0, stdout: "", stderr: "", timedOut: false, notFound: false };
		});
		const [hostStart, hostWait] = pickTools(["host_start", "host_wait"]);
		const ctx = makeCtx(ws, exec);

		await hostStart!.run({ host: "srvA", cmd: "ping -c 2 10.0.0.2", name: "p1" }, ctx);
		const waited = await hostWait!.run({ name: "p1", until: "NEVER_APPEARS", seconds: 5 }, ctx);
		expect(waited.ok).toBe(true);
		expect(waited.text).toMatch(/exited/i);
	});

	it("reattaches by name after restart and stopAll stops every started process", async () => {
		const ws = await makeTempDir();
		const stoppedNames: string[] = [];
		const { exec } = makeFakeExec((_cmd, args) => {
			const script = args[args.length - 1] ?? "";
			if (script.includes("command -v tmux")) {
				return { code: 0, stdout: "BACKEND=tmux\n", stderr: "", timedOut: false, notFound: false };
			}
			if (script.includes("tmux kill-session")) {
				stoppedNames.push(script);
				return { code: 0, stdout: "", stderr: "", timedOut: false, notFound: false };
			}
			if (script.includes(".kind")) {
				return { code: 0, stdout: "tmux\n", stderr: "", timedOut: false, notFound: false };
			}
			if (script.includes("tail -n")) {
				return { code: 0, stdout: "reattached log line\n", stderr: "", timedOut: false, notFound: false };
			}
			return { code: 0, stdout: "", stderr: "", timedOut: false, notFound: false };
		});
		const [hostStart, hostLogs] = pickTools(["host_start", "host_logs"]);
		const manager1 = new HostManager(ws);
		const ctx1 = makeCtx(ws, exec, { hostManager: manager1 });
		await hostStart!.run({ host: "srvA", cmd: "iperf3 -s", name: "srv1" }, ctx1);

		// Simulate app/session restart with a fresh HostManager
		const manager2 = new HostManager(ws);
		const ctx2 = makeCtx(ws, exec, { hostManager: manager2 });
		const logs = await hostLogs!.run({ name: "srv1", lines: 10 }, ctx2);
		expect(logs.ok).toBe(true);
		expect(logs.text).toContain("reattached log line");

		await manager2.stopAll(ctx2);
		expect(stoppedNames.length).toBe(1);
	});

	it("host_fetch copies files under 50 MB and refuses larger files with size", async () => {
		const ws = await makeTempDir();
		const srcDir = await makeTempDir();
		const smallFile = path.join(srcDir, "cap.pcap");
		await writeFile(smallFile, "pcap-bytes");

		const { exec } = makeFakeExec((cmd, args) => {
			if (cmd === "ssh" && (args[args.length - 1] ?? "").includes("stat -c%s")) {
				const target = args[args.length - 1] ?? "";
				if (target.includes("huge.pcap")) {
					return { code: 0, stdout: String(60 * 1024 * 1024) + "\n", stderr: "", timedOut: false, notFound: false };
				}
				return { code: 0, stdout: "1024\n", stderr: "", timedOut: false, notFound: false };
			}
			if (cmd === "scp") {
				return { code: 0, stdout: "", stderr: "", timedOut: false, notFound: false };
			}
			return { code: 0, stdout: "", stderr: "", timedOut: false, notFound: false };
		});
		const [hostFetch] = pickTools(["host_fetch"]);
		const ctx = makeCtx(ws, exec);

		// Local fetch
		const localRes = await hostFetch!.run({ host: "local", path: smallFile }, ctx);
		expect(localRes.ok).toBe(true);
		expect(localRes.text).toContain(".agentbench/fetched/cap.pcap");
		expect(await readFile(path.join(ws, ".agentbench", "fetched", "cap.pcap"), "utf8")).toBe("pcap-bytes");

		// Remote fetch over 50 MB
		const bigRes = await hostFetch!.run({ host: "srvA", path: "/tmp/huge.pcap" }, ctx);
		expect(bigRes.ok).toBe(false);
		expect(bigRes.text).toContain("60.0 MB");
		expect(bigRes.text).toContain("50 MB");
	});

	it("lists all 7 host tools on fpga and dpu off by default in the built-in group", async () => {
		const expected = ["host_run", "host_start", "host_logs", "host_send", "host_wait", "host_stop", "host_fetch"];
		for (const agentId of ["fpga", "dpu"]) {
			const detail = await readAgentDetail(path.resolve("agents"), agentId);
			for (const name of expected) {
				const tool = detail.tools.find((t) => t.name === name);
				expect(tool, `${agentId} should list ${name}`).toBeDefined();
				expect(tool!.enabled).toBe(false);
				expect(tool!.group).toBe("built-in");
			}
		}
	});
});
