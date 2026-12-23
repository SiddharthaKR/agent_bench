/**
 * Starts the app: the local server plus the browser app it serves.
 *
 *   npm run app -- [--port 4600] [--folder <project folder>] [--host 127.0.0.1]
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { hostname, networkInterfaces } from "node:os";
import { createEngine, type CoreEngine } from "../engine.ts";
import { createAppServer, type RouteHandler } from "./http.ts";
import { recoverJobs } from "../tools/vivado_job.ts";
import { embedKnowledge, knowledgeDir, seedKnowledge } from "../knowledge/library.ts";
import { embedSetupOf } from "../knowledge/embeddings.ts";
import { loadConnectors } from "../config.ts";
import { autoChooseEmbedding } from "../knowledge/auto-embed.ts";

export interface StartServerOptions {
	root: string;
	dataDir?: string;
	port: number;
	host: string;
	folder: string;
}

export interface ServerHandle {
	url: string;
	close: () => Promise<void>;
}

export async function startServer(options: StartServerOptions): Promise<ServerHandle> {
	const dataDir = options.dataDir ?? options.root;
	await seedKnowledge(options.root, dataDir).catch(() => { /* the library starts empty when the copy fails */ });
	// With no embedding model chosen yet, the first one a configured server offers is chosen. Then documents copied into
	// the library folder by hand get their vectors too. All of it runs in the background.
	const localConfig = path.join(dataDir, "config.local.json");
	void autoChooseEmbedding(options.root, localConfig).catch(() => undefined).then(() => loadConnectors(options.root, localConfig)).then((connectors) => {
		const setup = embedSetupOf(connectors?.library?.embed);
		if (setup) void embedKnowledge(knowledgeDir(options.root, path.join(dataDir, "config.local.json")), setup).catch(() => {});
	}).catch(() => {});
	const allowedHosts = options.host === "0.0.0.0"
		? [hostname(), ...Object.values(networkInterfaces()).flatMap((addresses) => (addresses ?? []).filter((address) => address.family === "IPv4").map((address) => address.address))]
		: [options.host];
	const agentsDirs = path.resolve(dataDir) === path.resolve(options.root)
		? [path.join(options.root, "agents")]
		: [path.join(dataDir, "agents"), path.join(options.root, "agents")];

	const extraWorkflowDirs: string[] = [];
	const extraRoutes: RouteHandler[] = [];
	const stopPlugins: (() => void | Promise<void>)[] = [];
	let engineRef: CoreEngine | undefined;
	// examples/eval is an optional add-on. A checkout loads plugin.ts; a desktop test build (build-desktop.sh
	// --with-evals) ships plugin.bundle.mjs instead, because the packaged app cannot import .ts. If it is
	// present but cannot load, the app starts without it and says why, rather than failing to start.
	const evalSource = path.join(options.root, "examples", "eval", "plugin.ts");
	const evalPluginPath = existsSync(evalSource) ? evalSource : path.join(options.root, "examples", "eval", "plugin.bundle.mjs");
	if (existsSync(evalPluginPath)) {
		try {
			const mod = await import(pathToFileURL(evalPluginPath).href) as {
				registerEval?: (opts: {
					root: string;
					dataDir: string;
					extraWorkflowDirs: string[];
					extraRoutes: RouteHandler[];
					getEngine: () => CoreEngine;
				}) => void | (() => void | Promise<void>);
			};
			const dispose = mod.registerEval?.({ root: options.root, dataDir, extraWorkflowDirs, extraRoutes, getEngine: () => engineRef! });
			if (typeof dispose === "function") stopPlugins.push(dispose);
		} catch (error) {
			extraRoutes.length = 0;
			extraWorkflowDirs.length = 0;
			console.warn(`The eval example (examples/eval) could not load, so the app starts without it: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	const engine = createEngine({ root: options.root, dataDir, agentsDirs, extraWorkflowDirs, defaultFolder: options.folder });
	engineRef = engine;
	// A Vivado job left running by an earlier app instance is shown as interrupted from the start.
	await recoverJobs(options.folder).catch(() => undefined);
	const server = createAppServer(engine, {
		root: options.root,
		allowedHosts,
		agentsDirs,
		webDir: path.join(options.root, "web", "dist"),
		runsDirs: [path.join(dataDir, "runs")],
		configLocalPath: path.join(dataDir, "config.local.json"),
		extraRoutes,
	});

	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(options.port, options.host, () => {
			server.off("error", reject);
			resolve();
		});
	});
	const address = server.address();
	const boundPort = address && typeof address !== "string" ? address.port : options.port;
	const urlHost = options.host === "0.0.0.0" ? "127.0.0.1" : options.host;
	let closing: Promise<void> | undefined;
	return {
		url: `http://${urlHost}:${boundPort}`,
		close: () => closing ??= (async () => {
			const results = await Promise.allSettled(stopPlugins.map(stop => stop()));
			for (const result of results) if (result.status === "rejected") console.error("An evaluation runner could not stop:", result.reason);
			await new Promise<void>((resolve) => {
				server.close(() => resolve());
				server.closeAllConnections();
			});
		})(),
	};
}

function option(name: string, fallback: string): string {
	const index = process.argv.indexOf(`--${name}`);
	const value = index >= 0 ? process.argv[index + 1] : undefined;
	return value && !value.startsWith("--") ? value : fallback;
}

const isEntry = Boolean(process.argv[1]) && path.resolve(process.argv[1]!) === path.resolve(fileURLToPath(import.meta.url));
if (isEntry) {
	const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
	const port = Number(option("port", process.env.PORT ?? "4600"));
	const folder = path.resolve(option("folder", process.cwd()));
	const host = option("host", "127.0.0.1");
	void startServer({ root: ROOT, dataDir: ROOT, port, host, folder }).then(({ url }) => {
		if (!["127.0.0.1", "localhost", "::1"].includes(host)) console.log(`Warning: anyone who can reach ${host}:${port} can read and change files in the project folders. Use this only on a network you trust.`);
		console.log(`Agent Bench is running at ${host === "127.0.0.1" ? url.replace("127.0.0.1", "localhost") : url}`);
		console.log(`Project folder: ${folder}`);
	});
}
