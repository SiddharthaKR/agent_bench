import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const promptPath = "/code/prompt.json";
if (!fs.existsSync(promptPath)) {
	console.error("Missing /code/prompt.json");
	process.exit(1);
}

const { prompt } = JSON.parse(fs.readFileSync(promptPath, "utf8"));
if (!prompt) {
	console.error("Empty prompt in /code/prompt.json");
	process.exit(1);
}

const baseUrl = process.env.CVDP_SERVER_BASE_URL;
const model = process.env.CVDP_SERVER_MODEL;
if (!baseUrl || !model) {
	console.error("Set CVDP_SERVER_BASE_URL and CVDP_SERVER_MODEL via CVDP_AGENT_ENV.");
	process.exit(1);
}

const cfg = {
	servers: {
		cvdp: {
			baseUrl,
			model,
			...(process.env.CVDP_SERVER_TEMPERATURE ? { temperature: Number(process.env.CVDP_SERVER_TEMPERATURE) } : {}),
			...(process.env.CVDP_SERVER_MAX_TOKENS ? { maxTokens: Number(process.env.CVDP_SERVER_MAX_TOKENS) } : {}),
			...(process.env.CVDP_SERVER_TIMEOUT ? { seconds: Number(process.env.CVDP_SERVER_TIMEOUT) } : {}),
			...(process.env.CVDP_SERVER_API_KEY ? { apiKey: process.env.CVDP_SERVER_API_KEY } : {}),
		},
	},
	commands: {
		lint: ["verilator", "--lint-only", "-Wall", "{files}"],
		synth: ["yosys", "-q", "-p", "read_verilog -sv {files}; synth; check -assert"],
		compile: ["iverilog", "-g2012", "-o", "{out}", "{files}"],
		simulate: ["vvp", "{out}"],
	},
};
fs.writeFileSync("/app/config.local.json", JSON.stringify(cfg, null, "\t"));

const res = spawnSync(
	"node",
	["/app/src/cli.ts", "--folder", "/code", "--agent", "fpga", "--server", "cvdp", "--protect", "prompt.json", "--task", prompt],
	{ stdio: "inherit" },
);
process.exit(res.status ?? 0);
