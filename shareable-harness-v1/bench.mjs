import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { replayRequest, runTool, runTrial } from "./harness.mjs";

const folder = path.dirname(fileURLToPath(import.meta.url));
const usage = `Usage
  node bench.mjs compare --replay
  node bench.mjs models --server 127|187
  node bench.mjs raw|harness|compare --server 127|187 [--model ID]
    [--task ID] [--repeat N] [--seconds N] [--drafts N] [--out DIR]
    [--verilogeval CHECKOUT --split dev|heldout|all] [--limit N]
`;

function number(value, option, fallback, max) {
  if (value === undefined) return fallback;
  const n = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(n) || n < 1 || n > max) {
    throw new Error(`--${option} must be an integer between 1 and ${max}.`);
  }
  return n;
}

function getTasks(opts) {
  const demos = path.join(folder, "tasks");
  let tasks;
  if (opts.verilogeval) {
    const dataset = path.resolve(opts.verilogeval, "dataset_spec-to-rtl");
    const names = readdirSync(dataset).filter(file => file.endsWith("_prompt.txt"))
      .map(file => file.slice(0, -"_prompt.txt".length)).sort();
    const split = opts.split ?? "dev";
    if (!["dev", "heldout", "all"].includes(split)) throw new Error("Unknown VerilogEval split.");
    tasks = names.filter((_, i) => split === "all" || ((i + 1) % 4 === 0) === (split === "dev"))
      .map(id => ({
        id, spec: path.join(dataset, `${id}_prompt.txt`),
        judge: ["test", "ref"].map(suffix => path.join(dataset, `${id}_${suffix}.sv`)),
      }));
  } else {
    if (opts.split) throw new Error("--split requires --verilogeval.");
    tasks = readdirSync(demos, { withFileTypes: true }).filter(entry => entry.isDirectory())
      .map(entry => entry.name).sort().map(id => ({
        id, spec: path.join(demos, id, "spec.md"), publicTest: path.join(demos, id, "public.sv"),
        judge: [path.join(demos, id, "judge.sv")],
      }));
  }
  if (opts.task) tasks = tasks.filter(task => task.id === opts.task);
  tasks = tasks.slice(0, number(opts.limit, "limit", tasks.length, 1000));
  if (!tasks.length) throw new Error("No matching tasks in the selected suite and split.");
  for (const task of tasks) {
    for (const file of [task.spec, task.publicTest, ...task.judge].filter(Boolean)) {
      if (!existsSync(file)) throw new Error(`Missing task input: ${file}`);
    }
  }
  return tasks;
}

function endpoint(server) {
  if (!["127", "187"].includes(server)) throw new Error("Select --server 127 or --server 187.");
  const variable = `HARNESS_SERVER_${server}`;
  const value = process.env[variable];
  if (!value) throw new Error(`Set ${variable} to the approved OpenAI-compatible /v1 URL.`);
  const url = new URL(value);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error(`${variable} must be an HTTP(S) base URL without credentials, query, or fragment.`);
  }
  const key = process.env[`${variable}_API_KEY`];
  const base = url.toString().replace(/\/+$/, "");
  return async (route, { body, signal } = {}) => {
    const response = await fetch(`${base}/${route}`, {
      method: body ? "POST" : "GET",
      headers: { "content-type": "application/json", ...(key ? { authorization: `Bearer ${key}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: signal ?? AbortSignal.timeout(10_000),
      redirect: "error",
    });
    if (!response.ok) throw new Error(`Server .${server} returned HTTP ${response.status} for /${route}.`);
    return response.json();
  };
}

async function availableModels(api, server) {
  let result;
  try { result = await api("models"); }
  catch (error) { throw new Error(`Cannot list models on .${server}. Check server reachability and its /v1 URL (${error.message}).`); }
  const ids = Array.isArray(result.data)
    ? [...new Set(result.data.map(model => model?.id).filter(id => typeof id === "string" && id))].sort()
    : [];
  if (!ids.length) throw new Error(`Server .${server} returned no model IDs.`);
  return ids;
}

async function main(argv) {
  const { values: opts, positionals } = parseArgs({
    args: argv, allowPositionals: true,
    options: Object.fromEntries(
      ["server", "model", "task", "repeat", "seconds", "drafts", "out", "verilogeval", "split", "limit"]
        .map(key => [key, { type: "string" }]).concat([["replay", { type: "boolean" }], ["help", { type: "boolean" }]]),
    ),
  });
  const [mode] = positionals;
  if (opts.help || !argv.length) { console.log(usage); return 0; }
  if (positionals.length !== 1 || !["raw", "harness", "compare", "models"].includes(mode)) throw new Error(usage);
  if (opts.replay && (opts.verilogeval || opts.server || opts.model || mode === "models")) {
    throw new Error("--replay uses the bundled fixtures and takes no server, model, or external benchmark.");
  }
  const api = opts.replay ? undefined : endpoint(opts.server);
  if (mode === "models") {
    console.log((await availableModels(api, opts.server)).join("\n"));
    return 0;
  }
  const tasks = getTasks(opts);
  const maxDrafts = number(opts.drafts, "drafts", 3, 12);
  const seconds = number(opts.seconds, "seconds", 120, 3600);
  const repeats = number(opts.repeat, "repeat", 1, 50);
  const tools = { compiler: process.env.IVERILOG || "iverilog", simulator: process.env.VVP || "vvp" };
  for (const command of Object.values(tools)) {
    const version = runTool(command, ["-V"], folder);
    if (version.error || version.status !== 0) throw new Error(`Unable to run ${command}. Install Icarus Verilog and set PATH or IVERILOG and VVP.`);
  }
  let model = "scripted replay";
  if (api) {
    const ids = await availableModels(api, opts.server);
    model = opts.model ?? (ids.length === 1 ? ids[0] : "");
    if (!ids.includes(model)) throw new Error(`Choose an exact --model ID from: ${ids.join(", ")}`);
  }
  const destination = path.resolve(opts.out ?? path.join(folder, "runs"));
  mkdirSync(destination, { recursive: true });
  const dir = mkdtempSync(path.join(destination, "verilog-"));
  const rows = [];
  const pairCounts = { bothPass: 0, harnessOnly: 0, rawOnly: 0, neither: 0, invalid: 0 };
  const invalid = row => ["MODEL_ERROR", "TOOL_ERROR"].includes(row.verdict);
  function saveSummary() {
    const summary = {
      model, server: opts.server ?? null, mode, replay: Boolean(opts.replay),
      suite: opts.verilogeval ? `VerilogEval/${opts.split ?? "dev"}` : "demo",
      seconds, maxDrafts, repeats, planned: tasks.length * repeats * (mode === "compare" ? 2 : 1),
      ...(mode === "compare" ? { pairCounts } : {}), rows,
    };
    writeFileSync(path.join(dir, "summary.json"), JSON.stringify(summary, null, 2) + "\n");
  }
  console.log(`${model}  |  ${dir}`);
  for (let repeat = 1; repeat <= repeats; repeat++) {
    for (const [index, task] of tasks.entries()) {
      const modes = mode === "compare" ? (index + repeat) % 2 ? ["raw", "harness"] : ["harness", "raw"] : [mode];
      const request = opts.replay ? replayRequest(task) : async (messages, { signal }) => {
        const reply = await api("chat/completions", { signal, body: {
          model, messages, temperature: 0, max_tokens: 4096, stream: false,
        } });
        const text = reply.choices?.[0]?.message?.content;
        if (typeof text !== "string") throw new Error("Server returned no text content.");
        return text;
      };
      const pair = {};
      for (const arm of modes) {
        const row = await runTrial({ task, mode: arm, request, tools, maxDrafts, seconds, dir: path.join(dir, task.id, `repeat-${repeat}`, arm) });
        pair[arm] = row;
        rows.push({ ...row, repeat });
        console.log(`${task.id}  #${repeat}  ${arm.padEnd(7)}  ${row.verdict.padEnd(15)}  ${row.modelCalls} ${opts.replay ? "replies" : "calls"}  ${(row.elapsedMs / 1000).toFixed(2)} s`);
      }
      if (mode === "compare") {
        const raw = pair.raw.verdict === "PASS";
        const harness = pair.harness.verdict === "PASS";
        if (invalid(pair.raw) || invalid(pair.harness)) pairCounts.invalid++;
        else if (raw && harness) pairCounts.bothPass++;
        else if (raw) pairCounts.rawOnly++;
        else if (harness) pairCounts.harnessOnly++;
        else pairCounts.neither++;
      }
      saveSummary();
    }
  }
  for (const arm of [...new Set(rows.map(row => row.mode))].sort()) {
    const armRows = rows.filter(row => row.mode === arm);
    const valid = armRows.filter(row => !invalid(row));
    console.log(`${arm}: ${valid.filter(row => row.verdict === "PASS").length}/${valid.length} passed, ${armRows.length - valid.length} infrastructure errors`);
  }
  if (mode === "compare") console.log(`Pairs: ${JSON.stringify(pairCounts)}`);
  console.log(path.join(dir, "summary.json"));
  return rows.some(invalid) ? 2 : rows.some(row => row.verdict !== "PASS") ? 1 : 0;
}

main(process.argv.slice(2)).then(code => { process.exitCode = code; }).catch(error => {
  console.error(error.message);
  process.exitCode = 2;
});
