import path from "node:path";
import { fileURLToPath } from "node:url";
import { generateReport } from "../../src/report/index.ts";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const VALID_SUITES = new Set(["verilog-eval", "rtllm", "project", "cvdp"]);
const VALID_MODES = new Set(["raw", "harness", "cheap"]);

export function parseCliArgs(argv) {
	const opts = {
		root: path.join(REPO_ROOT, "runs"),
		outDir: undefined,
		suites: [],
		servers: [],
		modes: [],
		runs: [],
		since: undefined,
		noHeldoutDetails: false,
	};
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === "--no-heldout-details") {
			opts.noHeldoutDetails = true;
			continue;
		}
		const val = argv[i + 1];
		if (!val || val.startsWith("--")) throw new Error(`Option ${arg} needs a value.`);
		switch (arg) {
			case "--root": opts.root = path.resolve(val); break;
			case "--out": opts.outDir = path.resolve(val); break;
			case "--suite":
				if (!VALID_SUITES.has(val)) throw new Error(`Invalid suite: ${val}`);
				opts.suites.push(val);
				break;
			case "--server": opts.servers.push(val); break;
			case "--mode":
				if (!VALID_MODES.has(val)) throw new Error(`Invalid mode: ${val}`);
				opts.modes.push(val);
				break;
			case "--run": opts.runs.push(path.resolve(val)); break;
			case "--since": opts.since = val; break;
			default: throw new Error(`Unknown option: ${arg}`);
		}
		i++;
	}
	if (!opts.outDir) {
		const stamp = new Date().toISOString().replace(/[:.]/g, "-");
		opts.outDir = path.join(REPO_ROOT, "runs", "reports", stamp);
	}
	return opts;
}

async function main(argv) {
	const opts = parseCliArgs(argv);
	const res = await generateReport(opts);
	console.log("Suite        | Server      | Mode    | 1st try | After repair  | Med s | TTFT s | Gen tok/s | Tok/pass | Runaways | Flips | Fixed by loop");
	console.log("-------------|-------------|---------|---------|---------------|-------|--------|-----------|----------|----------|-------|--------------");
	for (const s of res.data.summary) {
		const first = `${s.firstTryPassed}/${s.total}`;
		const passed = `${s.passed}/${s.total} (${s.passPct.toFixed(1)}%)`;
		const ttft = s.medianTtftS !== undefined ? s.medianTtftS.toFixed(2) : "n/a";
		const gen = s.medianGenTokPerSec !== undefined ? s.medianGenTokPerSec.toFixed(1) : "n/a";
		const tokPass = s.tokPerPass !== undefined ? String(Math.round(s.tokPerPass)) : "n/a";
		const runaways = s.runaways !== undefined ? String(s.runaways) : "n/a";
		const fixed = s.fixedByLoopCount !== undefined ? `${s.fixedByLoopCount} (${s.fixedByLoopPct?.toFixed(1)}%)` : "—";
		console.log(
			`${s.suite.padEnd(13)}| ${s.server.padEnd(12)}| ${s.mode.padEnd(8)}| ${first.padEnd(8)}| ${passed.padEnd(14)}| ${s.medianSeconds.toFixed(1).padEnd(6)}| ${ttft.padEnd(7)}| ${gen.padEnd(10)}| ${tokPass.padEnd(9)}| ${runaways.padEnd(9)}| ${String(s.flipCount).padEnd(6)}| ${fixed}`,
		);
	}
	if (res.data.paired.length > 0) {
		console.log("\nPaired wins & losses (Raw -> Harness):");
		console.log("Suite        | Split    | Server      | Model            | Paired | Both+ | Both- | Wins | Losses | Net | Unmatched | Skipped");
		console.log("-------------|----------|-------------|------------------|--------|-------|-------|------|--------|-----|-----------|--------");
		for (const p of res.data.paired) {
			const net = p.netDelta > 0 ? `+${p.netDelta}` : String(p.netDelta);
			const unm = `${p.unmatchedBaseline}/${p.unmatchedCandidate}`;
			console.log(
				`${p.suite.padEnd(13)}| ${p.level.padEnd(9)}| ${p.server.padEnd(12)}| ${p.model.padEnd(17)}| ${String(p.pairedTotal).padEnd(7)}| ${String(p.bothPassed).padEnd(6)}| ${String(p.bothFailed).padEnd(6)}| ${String(p.wins).padEnd(5)}| ${String(p.losses).padEnd(7)}| ${net.padEnd(4)}| ${unm.padEnd(10)}| ${p.skipped}`,
			);
		}
	}
	console.log(`\nHTML: ${res.htmlPath}`);
	console.log(`CSV:  ${res.csvPath}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	main(process.argv.slice(2)).catch((err) => {
		console.error(err instanceof Error ? err.message : String(err));
		process.exitCode = 2;
	});
}
