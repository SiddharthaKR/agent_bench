import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");

function readJson(file) {
	return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
}

export function serverEnvFromConfig(repoRoot, serverName, localConfigPath = process.env.AGENT_BENCH_CONFIG_LOCAL) {
	const shared = readJson(path.join(repoRoot, "config.json"));
	const local = readJson(localConfigPath || path.join(repoRoot, "config.local.json"));
	const server = { ...(shared.servers?.[serverName] ?? {}), ...(local.servers?.[serverName] ?? {}) };
	const overrides = JSON.parse(process.env.AGENT_BENCH_MODEL_OVERRIDES || "{}");
	if (typeof overrides[serverName] === "string" && overrides[serverName]) server.model = overrides[serverName];
	if (!server.baseUrl || !server.model) {
		throw new Error(`Unknown or incomplete server "${serverName}" in config.json.`);
	}
	const env = {
		CVDP_SERVER_NAME: serverName,
		CVDP_SERVER_BASE_URL: String(server.baseUrl),
		CVDP_SERVER_MODEL: String(server.model),
		CVDP_SERVER_TIMEOUT: String(server.seconds ?? 300),
	};
	if (server.maxTokens !== undefined) env.CVDP_SERVER_MAX_TOKENS = String(server.maxTokens);
	if (server.temperature !== undefined) env.CVDP_SERVER_TEMPERATURE = String(server.temperature);
	if (server.apiKey) env.CVDP_SERVER_API_KEY = String(server.apiKey);
	if (server.extra) env.CVDP_SERVER_EXTRA_JSON = JSON.stringify(server.extra);
	return env;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const serverName = process.argv[2];
	if (!serverName) {
		console.error("Usage: node scripts/bench/server_env.mjs <server>");
		process.exit(2);
	}
	const env = serverEnvFromConfig(REPO_ROOT, serverName);
	for (const [k, v] of Object.entries(env)) {
		console.log(`${k}=${v}`);
	}
}
