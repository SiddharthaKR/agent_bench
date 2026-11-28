/**
 * Starts the app: the local server plus the browser app it serves.
 *
 *   npm run app -- [--port 4600] [--folder <project folder>] [--host 127.0.0.1]
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { hostname, networkInterfaces } from "node:os";
import { createEngine } from "../engine.ts";
import { createAppServer } from "./http.ts";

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
	const allowedHosts = options.host === "0.0.0.0"
		? [hostname(), ...Object.values(networkInterfaces()).flatMap((addresses) => (addresses ?? []).filter((address) => address.family === "IPv4").map((address) => address.address))]
		: [options.host];
	const agentsDirs = path.resolve(dataDir) === path.resolve(options.root)
		? [path.join(options.root, "agents")]
		: [path.join(dataDir, "agents"), path.join(options.root, "agents")];

	const engine = createEngine({ root: options.root, dataDir, agentsDirs, defaultFolder: options.folder });
	const server = createAppServer(engine, {
		allowedHosts,
		agentsDirs,
		webDir: path.join(options.root, "web", "dist"),
		runsDirs: [path.join(dataDir, "runs")],
		configLocalPath: path.join(dataDir, "config.local.json"),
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
	return {
		url: `http://${urlHost}:${boundPort}`,
		close: () => new Promise<void>((resolve) => {
			server.close(() => resolve());
			server.closeAllConnections();
		}),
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
