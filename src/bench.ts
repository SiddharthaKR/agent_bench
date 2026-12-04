/**
 * `bench`: chat with an Agent Bench agent in a terminal.
 *
 *   bench [--folder <project>] [--agent <name>] [--server <name>] [--no-ask] [--data <dir>] [--url <app url>]
 *
 * Inside the app's terminal it talks to the running app (AGENT_BENCH_URL). Anywhere else
 * (an ssh shell) it starts the same server on its own, on a free local port, and talks to that.
 * Either way sessions are saved by the server, so they show in the app's session list.
 */
import { emitKeypressEvents } from "node:readline";
import { createInterface } from "node:readline/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { answerProposal, COMMAND_HELP, parseCommand, pick } from "./bench/commands.ts";
import { diffLines, headerLines, makeStyle, renderEvent, type RenderState } from "./bench/render.ts";
import { api, followEvents, type SavedSession } from "./bench/transport.ts";
import type { SessionEvent } from "./shared/api.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SWITCHES = { loadNotes: true, ipPins: true, vivadoLogDigest: true };
const USAGE = "Usage: bench [--folder <project>] [--agent <name>] [--server <name>] [--no-ask] [--data <dir>] [--url <app url>]\nRun bench . inside the Agent Bench terminal to open its current folder.";

export function parseBenchArgs(argv: string[]): { folder?: string; agent?: string; server?: string; data?: string; url?: string; noAsk: boolean; help: boolean } {
	const out: ReturnType<typeof parseBenchArgs> = { noAsk: false, help: false };
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i] ?? "";
		if (arg === "--no-ask") { out.noAsk = true; continue; }
		if (arg === "--help" || arg === "-h") { out.help = true; continue; }
		const name = arg.slice(2);
		if (!arg.startsWith("--") || !["folder", "agent", "server", "data", "url"].includes(name)) throw new Error(`Unknown option "${arg}". ${USAGE}`);
		const value = argv[++i];
		if (value === undefined || value.startsWith("--")) throw new Error(`Option ${arg} needs a value.`);
		out[name as "folder"] = value;
	}
	return out;
}

async function reachable(base: string): Promise<boolean> {
	try { return (await fetch(base + "/api/config", { signal: AbortSignal.timeout(2000) })).ok; }
	catch { return false; }
}

export async function main(): Promise<void> {
	const args = parseBenchArgs(process.argv.slice(2));
	if (args.help) { console.log(USAGE); return; }
	const folder = path.resolve(args.folder ?? process.cwd());
	const style = makeStyle(Boolean(process.stdout.isTTY));
	const print = (lines: string[]) => { for (const line of lines) console.log(line); };

	let base = args.url ?? process.env.AGENT_BENCH_URL;
	let via: "app" | "standalone" = "app";
	let closeServer: (() => Promise<void>) | undefined;
	if (base && !(await reachable(base))) {
		print([style.dim(`The app at ${base} does not answer; running on my own.`)]);
		base = undefined;
	}
	if (!base) {
		const { startServer } = await import("./server/main.ts");
		const handle = await startServer({ root: ROOT, dataDir: path.resolve(args.data ?? process.env.AGENT_BENCH_DATA ?? ROOT), port: 0, host: "127.0.0.1", folder });
		base = handle.url;
		closeServer = handle.close;
		via = "standalone";
	}
	const client = api(base);
	const config = await client.config();
	const agents = config.agents.map((agent) => agent.id);
	const servers = config.servers.map((server) => server.id);
	const chosen = (value: string | undefined, options: string[], preferred: string, what: string) => {
		const result = pick(value ?? (options.includes(preferred) ? preferred : options[0] ?? ""), options, what);
		if (!result.ok) throw new Error(result.text);
		return result.value;
	};

	const st = {
		agent: chosen(args.agent, agents, "general", "agent"),
		server: chosen(args.server, servers, "local", "server"),
		mode: "act" as "act" | "plan",
		askFirst: !args.noAsk,
		id: undefined as string | undefined,
		busy: false,
		pending: undefined as { kind: "proposal"; event: Extract<SessionEvent, { type: "proposal" }> } | { kind: "question"; id: string } | undefined,
		listed: [] as SavedSession[],
		follow: undefined as AbortController | undefined,
		closing: false,
	};
	const render: RenderState = { sent: [] };
	const idleWaiters: Array<() => void> = [];

	const rl = createInterface({ input: process.stdin, output: process.stdout, prompt: "> " });
	let promptTimer: ReturnType<typeof setTimeout> | undefined;
	/** Prompt once the events of a burst (such as a replayed session) have printed. */
	const promptSoon = () => { clearTimeout(promptTimer); promptTimer = setTimeout(showPrompt, 40); };
	let inputEnded = false;
	const showPrompt = () => {
		if (inputEnded) return;
		rl.setPrompt(st.pending?.kind === "proposal" ? "[y]es / [n]o / [d]iff > " : st.pending ? "answer > " : "> ");
		rl.prompt();
	};
	const header = () => {
		const model = config.servers.find((server) => server.id === st.server)?.model ?? "?";
		print(["", ...headerLines({ agent: st.agent, server: st.server, model, folder, mode: st.mode, askFirst: st.askFirst, switches: SWITCHES, via }, style), ""]);
	};
	const shutdown = async () => {
		if (st.closing) return;
		st.closing = true;
		if (st.busy && st.id) {
			await client.stop(st.id).catch(() => undefined);
			await Promise.race([new Promise<void>((resolve) => idleWaiters.push(resolve)), new Promise((resolve) => setTimeout(resolve, 3000))]);
		}
		st.follow?.abort();
		if (st.id) print([style.dim(`Session saved (${st.id}). Continue it with /continue in bench or from the session list in the app.`)]);
		rl.close();
		await closeServer?.();
		process.exit(0);
	};

	const onEvent = (event: SessionEvent) => {
		if (event.type === "status") {
			st.busy = event.state !== "idle";
			if (!st.busy) { for (const resolve of idleWaiters.splice(0)) resolve(); }
		}
		if (event.type === "proposal") st.pending = event.state === "pending" ? { kind: "proposal", event } : st.pending?.kind === "proposal" && st.pending.event.id === event.id ? undefined : st.pending;
		if (event.type === "question") st.pending = event.pending ? { kind: "question", id: event.id } : st.pending?.kind === "question" && st.pending.id === event.id ? undefined : st.pending;
		print(renderEvent(event, render, style));
		if (event.type === "status" && event.state === "idle" && !st.closing) promptSoon();
		if (event.type === "proposal" || event.type === "question") promptSoon();
	};
	const attach = (id: string) => {
		st.follow?.abort();
		const controller = new AbortController();
		st.follow = controller;
		st.id = id;
		followEvents(base!, id, onEvent, controller.signal).catch((error: unknown) => {
			if (!controller.signal.aborted) print([style.red(`! Lost the session connection: ${error instanceof Error ? error.message : String(error)}`)]);
		});
	};
	const detach = () => { st.follow?.abort(); st.id = undefined; st.busy = false; st.pending = undefined; };

	const stop = async () => {
		if (!st.id || !st.busy) return print([style.dim("Nothing is running.")]);
		await client.stop(st.id);
	};
	const sessionLines = (list: SavedSession[]) => list.map((info, index) => `  ${index + 1}${info.id === st.id ? "*" : " "} ${info.title}  ${style.dim(`${info.agent} / ${info.server} / ${info.updatedAt.slice(0, 16).replace("T", " ")}`)}`);

	async function command(line: string): Promise<void> {
		if (st.pending) {
			if (st.pending.kind === "question") {
				const { id } = st.pending;
				st.pending = undefined;
				await client.answer(st.id!, id, line.trim());
				return;
			}
			const result = answerProposal(st.pending.event, line);
			if (result.action === "invalid") return print([result.text]), showPrompt();
			if (result.action === "diff") return print(diffLines(st.pending.event.diff, style)), showPrompt();
			st.pending = undefined;
			await client.resolve(st.id!, result.proposalId, result.accept);
			return;
		}
		const cmd = parseCommand(line);
		if (cmd.kind === "say") {
			if (!cmd.text) return showPrompt();
			if (!st.id) attach((await client.create({ agent: st.agent, folder, server: st.server, askFirst: st.askFirst, mode: st.mode, ...SWITCHES })).id);
			render.sent.push(cmd.text);
			st.busy = true;
			await client.send(st.id!, cmd.text);
		} else if (cmd.kind === "error") print([cmd.text]);
		else if (cmd.kind === "help") print(COMMAND_HELP);
		else if (cmd.kind === "exit") return shutdown();
		else if (cmd.kind === "stop") await stop();
		else if (cmd.kind === "new") { detach(); header(); print([style.dim("New session; it is saved when you send your first message.")]); }
		else if (cmd.kind === "plan" || cmd.kind === "act") {
			st.mode = cmd.kind;
			if (st.id) await client.mode(st.id, cmd.kind);
			header();
		} else if (cmd.kind === "compact") {
			if (!st.id) print([style.dim("Nothing to compact yet.")]);
			else { print([style.dim("Compacting...")]); await client.compact(st.id); }
		} else if (cmd.kind === "agent" || cmd.kind === "server") {
			const options = cmd.kind === "agent" ? agents : servers;
			const current = cmd.kind === "agent" ? st.agent : st.server;
			if (!cmd.choice) print([`${cmd.kind}s: ${options.map((name, index) => `${index + 1} ${name}${name === current ? "*" : ""}`).join(", ")}  (use /${cmd.kind} <name or number>)`]);
			else {
				const result = pick(cmd.choice, options, cmd.kind);
				if (!result.ok) print([result.text]);
				else {
					if (cmd.kind === "agent") st.agent = result.value; else st.server = result.value;
					detach();
					header();
					print([style.dim("Started a new session; the earlier one stays saved.")]);
				}
			}
		} else if (cmd.kind === "sessions") {
			st.listed = await client.list(folder);
			print(st.listed.length ? sessionLines(st.listed) : ["No saved sessions in this folder."]);
		} else if (cmd.kind === "continue") {
			if (st.listed.length === 0 || !cmd.choice) st.listed = await client.list(folder);
			const found = !cmd.choice ? st.listed[0] : (() => {
				const result = pick(cmd.choice, st.listed.map((info) => info.id), "session");
				return result.ok ? st.listed.find((info) => info.id === result.value) : undefined;
			})();
			if (!found) print([cmd.choice ? `No session "${cmd.choice}". Use /sessions to see the numbers.` : "No saved sessions in this folder."]);
			else {
				const info = await client.open(found.id);
				detach();
				st.agent = info.agent;
				st.server = info.server;
				st.askFirst = info.askFirst;
				st.mode = info.mode ?? "act";
				header();
				print([style.dim(`Continuing "${info.title}".`)]);
				attach(info.id);
			}
		}
		if (!st.busy && !st.pending) showPrompt();
	}

	let queue: Promise<void> = Promise.resolve();
	rl.on("line", (line) => {
		queue = queue.then(() => command(line)).catch((error: unknown) => {
			print([style.red(`! ${error instanceof Error ? error.message : String(error)}`)]);
			showPrompt();
		});
	});
	rl.on("SIGINT", () => {
		if (st.busy) void stop().catch(() => undefined);
		else print([style.dim("Type /exit to leave.")]), showPrompt();
	});
	rl.on("close", () => {
		if (st.closing) return;
		inputEnded = true;
		// Input ended (a pipe or Ctrl+D): finish the queued lines and the running turn, then leave.
		const wait = () => { if (!st.busy) void shutdown(); else idleWaiters.push(wait); };
		void queue.then(wait);
	});
	if (process.stdin.isTTY) {
		emitKeypressEvents(process.stdin);
		process.stdin.on("keypress", (_text, key: { name?: string } | undefined) => {
			if (key?.name === "escape" && st.busy) void stop().catch(() => undefined);
		});
	}

	header();
	print([style.dim("Type a message, or /help for commands. Nothing is sent to the model until you do."), ""]);
	showPrompt();
}

