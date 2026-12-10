// The harness arm on the Pi agent (--engine pi): closer to how Agent Bench runs.
//
// Agent Bench runs its agent loop on Pi (@earendil-works/pi-agent-core). Here the
// model gets tools and decides when to call them, as in Agent Bench:
//
//   write_file   save the complete TopModule; the harness then compiles it, runs the
//                public test and extra checks, and returns the result with hints
//   read_skill   (with --skills ondemand) read one skill guide
//
// Like Agent Bench, tools are written as plain-text @tool blocks in the reply, not
// as JSON tool calls: small local models write text blocks more reliably.
//
// Everything else is shared with the plain engine (harness/loop.mjs): the guard,
// hints, Icarus checks, rules, skills, draft limit and the hidden judge. Raw is
// unchanged. Needs `npm install` in shareable-harness-v1 (Pi is an optional
// dependency); the plain engine needs nothing.

import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Agent } from "@earendil-works/pi-agent-core";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { firstLine, runExtraChecks } from "./checks.mjs";
import { extractCode, refuse } from "./guard.mjs";
import { hintsFor } from "./hints.mjs";
import { compilerLines, simulate } from "./icarus.mjs";
import { judgeFinal } from "./loop.mjs";
import { feedbackFor, messagesFor } from "./prompts.mjs";
import { pickSkills, skillMenu, skillText } from "./skills.mjs";

const ZERO = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
const USAGE = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: ZERO };

function toolGuide(menu) {
  return `
Tools. Call exactly one tool per reply, written exactly like this:

@tool write_file
---
module TopModule (...);
  ...
endmodule
@end

write_file saves your complete TopModule, compiles it and runs a check. The result comes back to you.${menu.length ? `

@tool read_skill
name: <skill name>
@end

read_skill returns one guide. Guides:
${menu.map(s => `- ${s.name}: ${s.description}`).join("\n")}` : ""}

When the check passes, reply with the single word DONE.
`;
}

// One @tool block: "@tool name", optional "key: value" lines, optional "---" body, "@end".
export function parseCall(text) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const start = lines.findIndex(l => /^\s*@tool\b/.test(l));
  if (start === -1) {
    // Small models often skip the tool and just write the module: treat it as write_file.
    const code = extractCode(text);
    return /\bmodule\s+TopModule\b/.test(code) ? { name: "write_file", args: { content: code }, recovered: true } : undefined;
  }
  const name = lines[start].trim().slice(5).replace(/^:/, "").trim();
  const args = {};
  let i = start + 1;
  for (; i < lines.length && !/^\s*@end\b/.test(lines[i]); i++) {
    if (lines[i].trim() === "---") {
      const end = lines.findIndex((l, k) => k > i && /^\s*@end\b/.test(l));
      args.content = lines.slice(i + 1, end === -1 ? undefined : end).join("\n").trim();
      break;
    }
    const m = lines[i].match(/^\s*(\w+)\s*:\s*(.*)$/);
    if (m) args[m[1]] = m[2].trim();
  }
  return { name, args };
}

function textOf(content) {
  return typeof content === "string" ? content : content.filter(b => b.type === "text").map(b => b.text).join("\n");
}

// Pi's transcript -> plain chat messages, with tool calls replayed as @tool text.
function toChat(messages) {
  const out = [];
  const push = (role, content) => {
    const last = out.at(-1);
    if (last && last.role === role && role !== "system") last.content += `\n\n${content}`;  // Gemma rejects two in a row
    else out.push({ role, content });
  };
  for (const m of messages) {
    if (m.role === "system" || m.role === "user") push(m.role, textOf(m.content));
    else if (m.role === "toolResult") push("user", `Result of ${m.toolName}:\n${textOf(m.content)}`);
    else if (m.role === "assistant") {
      push("assistant", m.content.map(b => b.type === "text" ? b.text
        : b.type !== "toolCall" ? ""
        : b.name === "write_file" ? `@tool write_file\n---\n${b.arguments.content ?? ""}\n@end`
        : `@tool ${b.name}\n${Object.entries(b.arguments).map(([k, v]) => `${k}: ${v}`).join("\n")}\n@end`).filter(Boolean).join("\n"));
    }
  }
  return out;
}

export async function runPiTrial({ task, request, dir, maxDrafts = 3, seconds = 120, skills, log = () => {} }) {
  mkdirSync(dir, { recursive: true });
  const started = Date.now();
  const trace = (type, fields = {}) => appendFileSync(path.join(dir, "trace.jsonl"),
    JSON.stringify({ type, ms: Date.now() - started, ...fields }) + "\n");

  const spec = readFileSync(task.spec, "utf8");
  const picked = pickSkills(skills, spec);
  const menu = skillMenu(skills);
  const loaded = picked.map(s => s.name);
  const systemPrompt = messagesFor(spec, "harness", skillText(picked))[0].content + toolGuide(menu);
  const prompt = `Question:\n${spec.replace(/\r\n?/g, "\n").trim()}\n\nWrite TopModule with the write_file tool.`;

  let drafts = 0, modelCalls = 0, toolCalls = 0, passed = false, final;
  let outcome = { verdict: "NO_CODE", detail: "No complete module received." };
  trace("start", { task: task.id, mode: "harness", engine: "pi", maxDrafts, seconds, skills: loaded, onDemand: menu.map(s => s.name) });
  if (picked.length) log(`  skills (preloaded): ${loaded.join(", ")}`);

  const result = (text, isError = false, terminate) => ({ content: [{ type: "text", text }], details: {}, isError, ...(terminate ? { terminate } : {}) });

  const writeFile = {
    name: "write_file", label: "write_file", description: "Save the complete TopModule, then compile and check it.",
    parameters: Type.Object({ content: Type.String() }),
    execute: async (_id, { content }) => {
      const code = extractCode(content) || content.trim();
      const draft = ++drafts;
      const refused = refuse(code);
      let check;
      if (refused) {
        check = { verdict: code ? "UNSUPPORTED_RTL" : "NO_CODE", detail: refused };
        outcome = check;
        trace("refused", { draft, reason: refused });
      } else {
        const draftDir = path.join(dir, `draft-${draft}`);
        mkdirSync(draftDir, { recursive: true });
        final = path.join(draftDir, "TopModule.sv");
        writeFileSync(final, code + "\n");
        // The same checks as the plain engine.
        check = simulate(final, task.publicTest ? [task.publicTest] : [], path.join(draftDir, "check"));
        if (check.verdict === "PASS") {
          const failed = runExtraChecks(final, path.join(draftDir, "check"));
          if (failed) check = { verdict: `CHECK_FAILED (${failed.name})`, log: failed.log, detail: firstLine(failed.log) || failed.name };
        }
        outcome = check;
        trace("check", { draft, verdict: check.verdict, detail: check.detail });
      }
      log(`  draft ${draft}: ${check.verdict}${check.verdict === "PASS" ? "" : `  ${check.detail}`}`);
      if (check.verdict === "PASS") { passed = true; return result("PASS: it compiled and passed the check. Reply DONE.", false, true); }
      if (check.verdict === "TOOL_ERROR") { final = undefined; return result(`The checker failed: ${check.detail}`, true, true); }
      const hints = check.log ? hintsFor(check.log, code) : [];
      for (const hint of hints) log(`           hint: ${hint}`);
      const left = maxDrafts - drafts;
      const text = feedbackFor(check.verdict, check.log ? compilerLines(check.log) : [check.detail], hints)
        .replace(/Fix it and return[^\n]*$/, left > 0 ? `Fix it and call write_file again with the entire corrected TopModule (${left} left).` : "No drafts left.");
      trace("feedback", { draft, hints, feedback: text });
      return result(text, true, left <= 0);
    },
  };
  const readSkill = {
    name: "read_skill", label: "read_skill", description: "Read one skill guide.",
    parameters: Type.Object({ name: Type.String() }),
    execute: async (_id, { name }) => {
      const skill = menu.find(s => s.name === name);
      trace("skill_request", { name, found: Boolean(skill) });
      log(`  model asked for skill ${name}${skill ? "" : " (unknown)"}`);
      if (!skill) return result(`No skill named "${name}". Available: ${menu.map(s => s.name).join(", ")}.`, true);
      if (!loaded.includes(name)) loaded.push(name);
      return result(skill.body);
    },
  };
  const invalid = {
    name: "invalid_call", label: "invalid_call", description: "A reply that was not a valid tool call.",
    parameters: Type.Object({ problem: Type.String() }),
    execute: async (_id, { problem }) => result(problem, true),
  };
  const tools = [writeFile, ...(menu.length ? [readSkill] : []), invalid];

  const deadline = AbortSignal.timeout(seconds * 1000);
  const streamFn = (model, context, options) => {
    const stream = createAssistantMessageEventStream();
    const base = { role: "assistant", content: [], api: model.api, provider: model.provider, model: model.id, usage: USAGE, stopReason: "stop", timestamp: Date.now() };
    (async () => {
      modelCalls++;
      const chat = toChat(context.messages);
      trace("request", { request: modelCalls, messages: chat.length });
      const reply = await request(chat, { draft: drafts + 1, signal: AbortSignal.any([deadline, options?.signal].filter(Boolean)) });
      const call = parseCall(reply);
      trace("response", { request: modelCalls, text: reply, tool: call?.name ?? null, recovered: call?.recovered || undefined });
      let block;
      if (!call) block = { type: "text", text: reply.trim() || "DONE" };
      else if (tools.some(t => t.name === call.name && t !== invalid)) block = { type: "toolCall", id: `call_${modelCalls}`, name: call.name, arguments: call.args };
      else block = { type: "toolCall", id: `call_${modelCalls}`, name: "invalid_call", arguments: { problem: `There is no tool "${call.name}". Use ${tools.filter(t => t !== invalid).map(t => t.name).join(" or ")}.` } };
      if (block.type === "toolCall") toolCalls++;
      const message = { ...base, content: [block], stopReason: block.type === "toolCall" ? "toolUse" : "stop" };
      stream.push({ type: "start", partial: { ...base } });
      if (block.type === "text") {
        stream.push({ type: "text_start", contentIndex: 0, partial: message });
        stream.push({ type: "text_delta", contentIndex: 0, delta: block.text, partial: message });
        stream.push({ type: "text_end", contentIndex: 0, content: block.text, partial: message });
      } else {
        stream.push({ type: "toolcall_start", contentIndex: 0, partial: message });
        stream.push({ type: "toolcall_end", contentIndex: 0, toolCall: block, partial: message });
      }
      stream.push({ type: "done", reason: message.stopReason, message });
      stream.end();
    })().catch(error => {
      const timeUp = deadline.aborted;
      outcome = { verdict: timeUp ? "TIME" : "MODEL_ERROR", detail: timeUp ? "time budget used up" : error.message };
      stream.push({ type: "error", reason: timeUp ? "aborted" : "error", error: { ...base, stopReason: "error", errorMessage: error.message } });
      stream.end();
    });
    return stream;
  };

  // Pi needs a model object; only id and api matter here, the request goes through `request`.
  const model = { id: "harness-model", name: "harness-model", api: "openai-completions", provider: "local", baseUrl: "",
    input: ["text"], cost: ZERO, reasoning: false, contextWindow: 65536, maxTokens: 4096 };
  const agent = new Agent({ initialState: { systemPrompt, model, tools }, streamFn, toolExecution: "sequential" });
  // Stop when the check passed, drafts ran out, or the model made too many requests.
  agent.finishTurn = async () => (passed || drafts >= maxDrafts || modelCalls >= maxDrafts * 3 ? { action: "end" } : undefined);
  const stop = () => agent.abort();
  deadline.addEventListener("abort", stop);
  try { await agent.prompt(prompt); } finally { deadline.removeEventListener("abort", stop); }

  if (["TIME", "MODEL_ERROR"].includes(outcome.verdict)) final = undefined;
  if (final) outcome = judgeFinal(final, task, dir);
  trace("verdict", outcome);
  return { task: task.id, mode: "harness", engine: "pi", skills: loaded, verdict: outcome.verdict, detail: outcome.detail, modelCalls, toolCalls, elapsedMs: Date.now() - started };
}
