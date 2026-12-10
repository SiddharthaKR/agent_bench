#!/usr/bin/env node
// Command line for the Verilog harness kit. Run with no arguments for help.

import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { checkIcarus } from "./harness/icarus.mjs";
import { runTrial } from "./harness/loop.mjs";
import { connect } from "./harness/model.mjs";
import { loadSkills, pickSkills } from "./harness/skills.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_DRAFTS = 3;
const MAX_DRAFTS = 12;

const HELP = `Verilog harness kit

  node bench.mjs replay
      Re-check real Gemma 4 E4B answers from the Agent Bench benchmark
      (raw reply vs harness drafts) with Icarus. No model server needed.

  node bench.mjs skills
      List the skill guides in skills/ and when each is picked.

  node bench.mjs models  --server 126|187
  node bench.mjs raw     --server 126|187 --model ID
  node bench.mjs harness --server 126|187 --model ID
  node bench.mjs compare --server 126|187 --model ID

Options
  --verilogeval DIR   use a VerilogEval checkout instead of the two demo tasks
  --split dev|heldout|all   VerilogEval split (default dev)
  --limit N           first N tasks only        --task ID   one task
  --repeat N          repeats (default 1)
  --time N            drafting budget in seconds per task and arm (default 120)
  --retries N         harness drafts after the first (default 2, 0 disables retries)
  --seconds N         same as --time
  --drafts N          total harness drafts including the first (default 3)
  --out DIR           where run folders go (default ./runs)
  --skills auto|all|NAME,NAME   preload skill guides into the prompt (raw and harness)
  --skills ondemand             list the skills; the model asks for the ones it wants
  --engine plain|pi             harness loop: plain (default, no install) or the Pi agent
                                as in Agent Bench (run npm install first)
`;

function int(value, name, fallback, max, min = 1) {
  if (value === undefined) return fallback;
  const n = Number(value);
  if (!/^\d+$/.test(value) || n < min || n > max) throw new Error(`--${name} must be a whole number from ${min} to ${max}.`);
  return n;
}

function demoTasks() {
  const dir = path.join(here, "tasks");
  return readdirSync(dir, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name).sort().map(id => ({
    id, spec: path.join(dir, id, "spec.md"), publicTest: path.join(dir, id, "public.sv"), judge: [path.join(dir, id, "judge.sv")],
  }));
}

function verilogEvalTasks(checkout, split = "dev") {
  if (!["dev", "heldout", "all"].includes(split)) throw new Error("--split must be dev, heldout or all.");
  const dataset = path.resolve(checkout, "dataset_spec-to-rtl");
  if (!existsSync(dataset)) throw new Error(`No VerilogEval dataset at ${dataset}. Clone it first (see README, section 2) and pass the clone folder to --verilogeval.`);
  const ids = readdirSync(dataset).filter(f => f.endsWith("_prompt.txt")).map(f => f.slice(0, -"_prompt.txt".length)).sort();
  // Agent Bench split: every fourth problem is dev, the rest are held out.
  return ids.filter((_, i) => split === "all" || ((i + 1) % 4 === 0) === (split === "dev")).map(id => ({
    id, spec: path.join(dataset, `${id}_prompt.txt`), judge: ["test", "ref"].map(s => path.join(dataset, `${id}_${s}.sv`)),
  }));
}

function recordedTasks() {
  const dir = path.join(here, "recorded");
  const index = JSON.parse(readFileSync(path.join(dir, "index.json"), "utf8"));
  return { index, tasks: index.cases.map(c => ({
    id: c.id, spec: path.join(dir, c.id, "spec.txt"), judge: ["test.sv", "ref.sv"].map(f => path.join(dir, c.id, f)), recorded: c,
  })) };
}

// Plays back what the model really answered: raw.sv for raw, harness-N.sv for draft N.
function playback(task, mode) {
  const dir = path.dirname(task.spec);
  return async (_messages, { draft }) => {
    let file = path.join(dir, mode === "raw" ? "raw.sv" : `harness-${Math.min(draft, task.recorded.drafts)}.sv`);
    return `[BEGIN]\n${readFileSync(file, "utf8")}[DONE]`;
  };
}

const pad = (s, n) => String(s).padEnd(n);

async function main(argv) {
  const { values: o, positionals } = parseArgs({ args: argv, allowPositionals: true, options: {
    server: { type: "string" }, model: { type: "string" }, task: { type: "string" }, repeat: { type: "string" },
    time: { type: "string" }, seconds: { type: "string" }, retries: { type: "string" }, drafts: { type: "string" },
    out: { type: "string" }, verilogeval: { type: "string" },
    split: { type: "string" }, limit: { type: "string" }, skills: { type: "string" }, engine: { type: "string" }, help: { type: "boolean" },
  } });
  const [command] = positionals;
  if (o.help || !command) { console.log(HELP); return 0; }
  if (positionals.length !== 1 || !["replay", "skills", "models", "raw", "harness", "compare"].includes(command)) throw new Error(HELP);

  if (command === "skills") {
    for (const s of loadSkills()) console.log(`${s.name.padEnd(22)} ${s.description}
${"".padEnd(22)} picked by auto when the spec matches /${s.match?.source ?? ""}/i
`);
    return 0;
  }
  if (o.skills !== undefined) {
    if (command === "replay") throw new Error("--skills does not apply to replay: it plays back recorded answers.");
    pickSkills(o.skills, "");   // fails early on an unknown skill name
  }

  const engine = o.engine ?? "plain";
  if (!["plain", "pi"].includes(engine)) throw new Error("--engine must be plain or pi.");
  let harnessTrial = runTrial;
  if (engine === "pi") {
    if (!["harness", "compare"].includes(command)) throw new Error("--engine pi changes the harness arm: use harness or compare.");
    try { ({ runPiTrial: harnessTrial } = await import("./harness/pi.mjs")); }
    catch (error) {
      if (error.code !== "ERR_MODULE_NOT_FOUND") throw error;
      throw new Error("--engine pi needs the Pi agent: run npm install in shareable-harness-v1 first.");
    }
  }

  if (command === "models") { console.log((await connect(o.server).models()).join("\n")); return 0; }

  if (o.time !== undefined && o.seconds !== undefined) throw new Error("Choose either --time or --seconds.");
  if (o.retries !== undefined && o.drafts !== undefined) throw new Error("Choose either --retries or --drafts.");
  const seconds = o.time === undefined ? int(o.seconds, "seconds", 120, 3600) : int(o.time, "time", 120, 3600);
  const maxDrafts = o.retries === undefined
    ? int(o.drafts, "drafts", DEFAULT_DRAFTS, MAX_DRAFTS)
    : 1 + int(o.retries, "retries", DEFAULT_DRAFTS - 1, MAX_DRAFTS - 1, 0);
  const repeats = command === "replay" ? 1 : int(o.repeat, "repeat", 1, 50);
  const arms = command === "raw" ? ["raw"] : command === "harness" ? ["harness"] : ["raw", "harness"];
  checkIcarus();

  let tasks, model, request, header;
  if (command === "replay") {
    const rec = recordedTasks();
    tasks = rec.tasks;
    model = `${rec.index.model}, recorded`;
    header = `Replaying real answers from ${rec.index.run}.\nEach draft is re-checked now with Icarus; the judge is VerilogEval's hidden testbench.`;
  } else {
    // Check local inputs before contacting the server.
    tasks = o.verilogeval ? verilogEvalTasks(o.verilogeval, o.split) : demoTasks();
    const server = connect(o.server);
    const ids = await server.models();
    model = o.model ?? (ids.length === 1 ? ids[0] : undefined);
    if (!ids.includes(model)) throw new Error(`Pick --model from: ${ids.join(", ")}`);
    request = server.chat(model);
    header = `Model ${model} on .${o.server}${engine === "pi" ? ", harness engine: pi" : ""}${o.skills ? `, skills: ${o.skills}` : ""}`;
  }
  if (o.task) tasks = tasks.filter(t => t.id === o.task);
  tasks = tasks.slice(0, int(o.limit, "limit", tasks.length, 1000));
  if (!tasks.length) throw new Error("No tasks match.");
  for (const t of tasks) for (const f of [t.spec, t.publicTest, ...t.judge].filter(Boolean)) if (!existsSync(f)) throw new Error(`Missing ${f}`);

  const outRoot = path.resolve(o.out ?? path.join(here, "runs"));
  mkdirSync(outRoot, { recursive: true });
  const runDir = mkdtempSync(path.join(outRoot, `${command}-`));
  console.log(`${header}\nRun folder: ${runDir}\n`);

  const rows = [];
  for (let repeat = 1; repeat <= repeats; repeat++) {
    for (const [i, task] of tasks.entries()) {
      console.log(`${task.id}${repeats > 1 ? `  (repeat ${repeat})` : ""}`);
      // Alternate arm order so neither arm always gets a warm model.
      const order = arms.length === 2 && command !== "replay" && (i + repeat) % 2 === 0 ? [...arms].reverse() : arms;
      for (const mode of order) {
        if (mode === "harness") console.log("  harness:");
        const row = await (mode === "harness" ? harnessTrial : runTrial)({
          task, mode, maxDrafts, seconds, log: line => console.log(`  ${line}`),
          request: request ?? playback(task, mode), skills: o.skills,
          dir: path.join(runDir, task.id, `repeat-${repeat}`, mode),
        });
        rows.push({ ...row, repeat });
        console.log(`  ${pad(mode, 8)} judge: ${pad(row.verdict, 14)} ${row.detail ? `(${row.detail})` : ""}`);
      }
      console.log("");
    }
  }

  const summary = { model, command, engine, skills: o.skills ?? null, seconds, maxDrafts, repeats, rows };
  writeFileSync(path.join(runDir, "summary.json"), JSON.stringify(summary, null, 2) + "\n");
  const infra = r => ["MODEL_ERROR", "TOOL_ERROR"].includes(r.verdict);
  console.log("Result (hidden judge)");
  for (const mode of arms) {
    const mine = rows.filter(r => r.mode === mode);
    const ok = mine.filter(r => r.verdict === "PASS").length;
    const bad = mine.filter(infra).length;
    console.log(`  ${pad(mode, 8)} ${ok}/${mine.length - bad} passed${bad ? `, ${bad} infrastructure errors (not counted)` : ""}`);
  }
  if (arms.length === 2) {
    const pairs = { harnessOnly: 0, rawOnly: 0, both: 0, neither: 0 };
    for (const r of rows.filter(r => r.mode === "raw")) {
      const h = rows.find(x => x.mode === "harness" && x.task === r.task && x.repeat === r.repeat);
      if (infra(r) || infra(h)) continue;
      const a = r.verdict === "PASS", b = h.verdict === "PASS";
      pairs[a && b ? "both" : b ? "harnessOnly" : a ? "rawOnly" : "neither"]++;
    }
    console.log(`  pairs    harness only ${pairs.harnessOnly}, raw only ${pairs.rawOnly}, both ${pairs.both}, neither ${pairs.neither}`);
  }
  console.log(`\nTraces: ${runDir}${path.sep}<task>${path.sep}repeat-1${path.sep}<arm>${path.sep}trace.jsonl`);
  return rows.some(infra) ? 2 : 0;
}

main(process.argv.slice(2)).then(code => { process.exitCode = code; }).catch(error => {
  console.error(error.message);
  process.exitCode = 2;
});
