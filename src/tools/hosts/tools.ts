import type { ToolSpec } from "../../types.ts";
import { digestXilinxLog } from "../xilinx_digest.ts";
import { HostManager, resolveHost, runOnHost, type HostToolContext } from "./manager.ts";
import { classifyHostCommand } from "./safety.ts";

const MAX_LINES = 80;
const DEFAULT_RUN_SECONDS = 60;
const DEFAULT_WAIT_SECONDS = 30;

function managerFor(ctx: HostToolContext): HostManager {
	if (!ctx.hostManager) ctx.hostManager = new HostManager(ctx.workspace);
	return ctx.hostManager;
}

async function checkSafety(
	hostName: string,
	cmd: string,
	ctx: HostToolContext,
): Promise<{ ok: true } | { ok: false; text: string }> {
	const resolved = resolveHost(hostName, ctx);
	if (!resolved.ok) return { ok: false, text: resolved.error };
	const verdict = classifyHostCommand(cmd, resolved.host, { askRemote: ctx.askRemote });
	if (verdict.decision === "deny") {
		return { ok: false, text: verdict.reason ?? "Command is refused." };
	}
	if (verdict.decision === "ask") {
		const hostCtx = ctx as HostToolContext & { hostCallApproved?: boolean };
		if (hostCtx.hostCallApproved) {
			hostCtx.hostCallApproved = false;
			return { ok: true };
		}
		if (ctx.onQuestion) {
			const answer = await ctx.onQuestion({
				question: `Run on host "${hostName}": ${cmd}`,
				assumption: "no",
			}, ctx.signal);
			if (answer && /^(?:y|yes|ok|allow|approve|approved)$/i.test(answer.trim())) {
				return { ok: true };
			}
			return { ok: false, text: `Rejected: user did not approve "${cmd}" on "${hostName}".` };
		}
		return { ok: false, text: `Approval required before running "${cmd}" on "${hostName}".` };
	}
	return { ok: true };
}

export const hostRun: ToolSpec = {
	name: "host_run",
	summary: "Run a short command on a configured host (or locally if the host has no ssh).",
	args: [
		{ name: "host", type: "string", required: true, help: "host name from config.json / config.local.json" },
		{ name: "cmd", type: "string", required: true, help: "the command to run" },
		{ name: "seconds", type: "number", required: false, help: `time limit, default ${DEFAULT_RUN_SECONDS}` },
	],
	async run(args, ctx) {
		const hostCtx = ctx as HostToolContext;
		const hostName = String(args.host ?? "").trim();
		const cmd = String(args.cmd ?? "").trim();
		if (!cmd) return { ok: false, text: "Give a command to run." };

		const resolved = resolveHost(hostName, hostCtx);
		if (!resolved.ok) return { ok: false, text: resolved.error };

		const gate = await checkSafety(hostName, cmd, hostCtx);
		if (!gate.ok) return gate;

		const seconds = Number(args.seconds) > 0 ? Number(args.seconds) : DEFAULT_RUN_SECONDS;
		const result = await runOnHost(resolved.host, cmd, ctx, seconds * 1000);
		const raw = [result.stdout, result.stderr].filter(Boolean).join("\n");
		const digest = await digestXilinxLog({
			command: cmd,
			output: raw,
			exitCode: result.code,
			timedOut: result.timedOut,
			timeoutSeconds: seconds,
			workspace: ctx.workspace,
			maxLines: MAX_LINES,
			enabled: hostCtx.vivadoLogDigest,
		});
		if (digest) {
			return { ok: !result.timedOut && result.code === 0, text: digest.text };
		}
		const lines = raw.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n");
		const shown = lines.slice(-MAX_LINES);
		const head = result.timedOut ? `Timed out after ${seconds} s.` : `Exit code: ${result.code ?? "none"}`;
		const cut = lines.length > MAX_LINES ? `\n(showing the last ${MAX_LINES} of ${lines.length} lines)` : "";
		return { ok: !result.timedOut && result.code === 0, text: `${head}${cut}\n${shown.join("\n")}`.trimEnd() };
	},
};

export const hostStart: ToolSpec = {
	name: "host_start",
	summary: "Start a long-running detached process on a configured host (tmux, screen, or nohup).",
	args: [
		{ name: "host", type: "string", required: true, help: "host name from config" },
		{ name: "cmd", type: "string", required: true, help: "the command to run" },
		{ name: "name", type: "string", required: true, help: "unique name for this process" },
		{ name: "ready", type: "string", required: false, help: "optional text to wait for in the log" },
	],
	async run(args, ctx) {
		const hostCtx = ctx as HostToolContext;
		const hostName = String(args.host ?? "").trim();
		const cmd = String(args.cmd ?? "").trim();
		const name = String(args.name ?? "").trim();
		const ready = args.ready !== undefined ? String(args.ready) : undefined;
		if (!cmd) return { ok: false, text: "Give a command to run." };
		if (!name) return { ok: false, text: "Give a process name." };

		const gate = await checkSafety(hostName, cmd, hostCtx);
		if (!gate.ok) return gate;

		return managerFor(hostCtx).start(hostName, cmd, name, hostCtx, ready);
	},
};

export const hostLogs: ToolSpec = {
	name: "host_logs",
	summary: "Read the last lines of a started host process log.",
	args: [
		{ name: "name", type: "string", required: true, help: "process name passed to host_start" },
		{ name: "lines", type: "number", required: false, help: "number of lines from the end, default 50" },
	],
	async run(args, ctx) {
		const name = String(args.name ?? "").trim();
		const lines = Number(args.lines) > 0 ? Number(args.lines) : 50;
		return managerFor(ctx as HostToolContext).logs(name, lines, ctx as HostToolContext);
	},
};

export const hostSend: ToolSpec = {
	name: "host_send",
	summary: "Send input text to a running tmux/screen host process.",
	args: [
		{ name: "name", type: "string", required: true, help: "process name passed to host_start" },
		{ name: "text", type: "string", required: true, help: "input line to send" },
	],
	async run(args, ctx) {
		const name = String(args.name ?? "").trim();
		const text = String(args.text ?? "");
		return managerFor(ctx as HostToolContext).send(name, text, ctx as HostToolContext);
	},
};

export const hostWait: ToolSpec = {
	name: "host_wait",
	summary: "Wait until a host process log matches text or the process exits.",
	args: [
		{ name: "name", type: "string", required: true, help: "process name passed to host_start" },
		{ name: "until", type: "string", required: false, help: "optional text to wait for in the log" },
		{ name: "seconds", type: "number", required: false, help: `time limit, default ${DEFAULT_WAIT_SECONDS}` },
	],
	async run(args, ctx) {
		const name = String(args.name ?? "").trim();
		const until = args.until !== undefined && String(args.until) !== "" ? String(args.until) : undefined;
		const seconds = Number(args.seconds) > 0 ? Number(args.seconds) : DEFAULT_WAIT_SECONDS;
		return managerFor(ctx as HostToolContext).wait(name, until, seconds, ctx as HostToolContext);
	},
};

export const hostStop: ToolSpec = {
	name: "host_stop",
	summary: "Stop a started host process and its process group.",
	args: [
		{ name: "name", type: "string", required: true, help: "process name passed to host_start" },
	],
	async run(args, ctx) {
		const name = String(args.name ?? "").trim();
		return managerFor(ctx as HostToolContext).stop(name, ctx as HostToolContext);
	},
};

export const hostFetch: ToolSpec = {
	name: "host_fetch",
	summary: "Copy one file from a host into .agentbench/fetched/ (50 MB limit).",
	args: [
		{ name: "host", type: "string", required: true, help: "host name from config" },
		{ name: "path", type: "string", required: true, help: "file path on that host" },
	],
	async run(args, ctx) {
		const hostName = String(args.host ?? "").trim();
		const remotePath = String(args.path ?? "").trim();
		return managerFor(ctx as HostToolContext).fetch(hostName, remotePath, ctx as HostToolContext);
	},
};

export const hostTools: ToolSpec[] = [
	hostRun,
	hostStart,
	hostLogs,
	hostSend,
	hostWait,
	hostStop,
	hostFetch,
];
