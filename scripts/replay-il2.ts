// IL2 replay, read-only: what each header reader makes of every .v file in a folder. Run it with --src pointing at a
// harness checkout to compare versions (default: this one).
// Usage: npx tsx scripts/replay-il2.ts <hdl-folder> [--src <harness-root>]
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const folder = path.resolve(process.argv[2]!);
const src = process.argv.includes("--src") ? path.resolve(process.argv[process.argv.indexOf("--src") + 1]!) : path.resolve(import.meta.dirname, "..");
const load = (rel: string) => import(pathToFileURL(path.join(src, rel)).href);
const { designHeaders } = await load("src/tools/interface.ts");
const { benchHeaders } = await load("src/tbgen.ts");
const { buildRepoMap } = await load("src/repo-map.ts");
const { collectProjectFacts } = await load("src/fpga/project-facts.ts");

const map: string = (await buildRepoMap(folder)).text;
const facts = await collectProjectFacts(folder);
for (const file of fs.readdirSync(folder).filter((f) => /\.s?v$/.test(f)).sort()) {
	const text = fs.readFileSync(path.join(folder, file), "utf8");
	const headers = designHeaders(text) ?? benchHeaders(text);
	const bench = headers ? headers.map((h: { name: string; ports: unknown[] }) => `${h.name}:${h.ports.length}`).join(" ") : "UNREADABLE";
	const line = map.split("\n").find((l) => l.startsWith(`${file}:`) || l.includes(`/${file}:`)) ?? "(not in map)";
	const factPorts = facts.modules.filter((m: { file: string }) => path.basename(m.file) === file).map((m: { name: string; ports: string[] }) => `${m.name}:${m.ports.length}`).join(" ");
	console.log(`${file.padEnd(14)} bench reader ${bench.padEnd(18)} facts ${factPorts.padEnd(18)} map ${line.slice(0, 150)}`);
}
