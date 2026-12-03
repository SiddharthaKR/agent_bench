import path from "node:path";
import { parseArgs } from "node:util";
import { loadConfig } from "../../../src/config.ts";
import { loadRossSetup } from "../src/ross-setup.ts";
import { buildRossGridReport } from "../src/ross-grid-report.ts";
import { dataDirFromConfigLocal, loadWorkflowChoice } from "../src/workflow-lookup.ts";

const root = path.resolve(import.meta.dirname, "../../..");

const { values, positionals } = parseArgs({
	allowPositionals: true,
	options: {
		check: { type: "boolean", default: false },
		workflow: { type: "string" },
		"workflow-ross": { type: "string" },
	},
});

const configLocalPath = process.env.AGENT_BENCH_CONFIG_LOCAL ?? path.join(root, "config.local.json");
const dataDir = dataDirFromConfigLocal(process.env.AGENT_BENCH_CONFIG_LOCAL);

if (values.check) {
	const wf = values.workflow;
	const wfRoss = values["workflow-ross"];
	if (!wf || !wfRoss) throw new Error("Both --workflow and --workflow-ross are required.");
	if (wf === wfRoss) throw new Error("--workflow and --workflow-ross must be different.");
	const config = await loadConfig(root, process.env.AGENT_BENCH_CONFIG_LOCAL);
	const knownServers = Object.keys(config.servers);
	await loadRossSetup(configLocalPath, root);
	await loadWorkflowChoice(wf, { root, dataDir, knownServers });
	await loadWorkflowChoice(wfRoss, { root, dataDir, knownServers });
	process.exit(0);
}

if (positionals.length !== 4) {
	throw new Error("Usage: ross_grid_report.ts [--workflow <id>] [--workflow-ross <id>] <A> <B> <C> <D>");
}

const report = await buildRossGridReport({
	folders: [
		path.resolve(positionals[0]!),
		path.resolve(positionals[1]!),
		path.resolve(positionals[2]!),
		path.resolve(positionals[3]!),
	],
	workflowSpecC: values.workflow,
	workflowSpecD: values["workflow-ross"],
	root,
	dataDir,
});
console.log(report);
