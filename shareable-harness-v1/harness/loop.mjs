// The harness: draft -> check -> feedback -> revise, then an independent judge.
//
//   raw      one request, the reply is final.
//   harness  Verilog rules in the prompt; every draft is compiled (and run
//            against the public smoke test when the task has one); failures
//            go back to the model with a hint; up to maxDrafts drafts.
//
// Both arms are scored by the same hidden judge, which the model never sees.

import { appendFileSync, copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { extractCode, refuse } from "./guard.mjs";
import { hintsFor } from "./hints.mjs";
import { firstLine, runExtraChecks } from "./checks.mjs";
import { compilerLines, simulate } from "./icarus.mjs";
import { feedbackFor, messagesFor } from "./prompts.mjs";
import { menuText, pickSkills, skillMenu, skillRequest, skillText } from "./skills.mjs";

// The hidden judge, shared by both arms and both engines. The model never sees it.
export function judgeFinal(final, task, dir) {
  copyFileSync(final, path.join(dir, "TopModule.sv"));
  const verdict = simulate(final, task.judge, path.join(dir, "judge"));
  return { verdict: verdict.verdict, detail: verdict.detail };
}

export async function runTrial({ task, mode, request, dir, maxDrafts = 3, seconds = 120, skills, log = () => {} }) {
  mkdirSync(dir, { recursive: true });
  const started = Date.now();
  const deadline = started + seconds * 1000;
  const trace = (type, fields = {}) => appendFileSync(path.join(dir, "trace.jsonl"),
    JSON.stringify({ type, ms: Date.now() - started, ...fields }) + "\n");

  const spec = readFileSync(task.spec, "utf8");
  // Skills (optional) go to whichever arm runs, so compare still differs only by the harness loop.
  const picked = pickSkills(skills, spec);           // preloaded skills
  const menu = skillMenu(skills);                     // on-demand skills the model may ask for
  const messages = messagesFor(spec, mode, skillText(picked) + menuText(menu));
  const loaded = picked.map(s => s.name);
  const limit = mode === "raw" ? 1 : maxDrafts;
  let final;                                   // path of the RTL that goes to the judge
  let outcome = { verdict: "NO_CODE", detail: "No complete module received." };
  let modelCalls = 0;
  trace("start", { task: task.id, mode, maxDrafts: limit, seconds, skills: loaded, onDemand: menu.map(s => s.name) });
  if (picked.length) log(`  skills (preloaded): ${loaded.join(", ")}`);
  if (menu.length) log(`  skills (on demand): ${menu.length} offered`);

  for (let draft = 1; draft <= limit; draft++) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) { outcome = { verdict: "TIME", detail: "time budget used up" }; final = undefined; break; }

    // 1. Ask the model. With on-demand skills it may first ask for a guide.
    let reply;
    try {
      for (let asked = 0; ; asked++) {
        modelCalls++;
        reply = await request(messages, { draft, signal: AbortSignal.timeout(Math.max(1, deadline - Date.now())) });
        const want = menu.length ? skillRequest(reply) : "";
        if (!want || extractCode(reply) || asked >= 2) break;
        const skill = menu.find(s => s.name === want);
        // The guide joins the instructions, then the model is asked again.
        messages[0].content += skill ? skillText([skill]) : `\n(There is no skill named "${want}". Write the code now.)\n`;
        if (skill && !loaded.includes(skill.name)) loaded.push(skill.name);
        trace("skill_request", { draft, name: want, found: Boolean(skill) });
        log(`  draft ${draft}: model asked for skill ${want}${skill ? "" : " (unknown)"}`);
      }
    } catch (error) {
      outcome = { verdict: error.name === "TimeoutError" ? "TIME" : "MODEL_ERROR", detail: error.message };
      final = undefined;
      break;
    }
    const code = extractCode(reply);
    const draftDir = path.join(dir, `draft-${draft}`);
    mkdirSync(draftDir, { recursive: true });
    writeFileSync(path.join(draftDir, "reply.txt"), reply);
    trace("draft", { draft, chars: code.length });

    // 2. Guard: refuse non-RTL.
    const refused = refuse(code);
    final = undefined;
    if (refused) {
      outcome = { verdict: code ? "UNSUPPORTED_RTL" : "NO_CODE", detail: refused };
      trace("refused", { draft, reason: refused });
      log(`  draft ${draft}: refused (${refused})`);
    } else {
      const file = path.join(draftDir, "TopModule.sv");
      writeFileSync(file, code + "\n");
      final = file;
      if (mode === "raw") break;

      // 3. Check with the tools the model is allowed to see.
      let check = simulate(file, task.publicTest ? [task.publicTest] : [], path.join(draftDir, "check"));
      if (check.verdict === "PASS") {
        // Extra tools from harness/checks.mjs (lint, synthesis, your own).
        const failed = runExtraChecks(file, path.join(draftDir, "check"));
        if (failed) check = { verdict: `CHECK_FAILED (${failed.name})`, log: failed.log, detail: firstLine(failed.log) || failed.name };
      }
      outcome = check;
      trace("check", { draft, verdict: check.verdict, detail: check.detail });
      log(`  draft ${draft}: ${check.verdict}${check.verdict === "PASS" ? "" : `  ${check.detail}`}`);
      if (check.verdict === "PASS") break;
      if (check.verdict === "TOOL_ERROR") { final = undefined; break; }
    }

    // 4. Feed the failure back. Keep only the latest draft and failure in context.
    if (draft < limit) {
      const hints = outcome.log ? hintsFor(outcome.log, code) : [];
      const lines = outcome.log ? compilerLines(outcome.log) : [outcome.detail];
      const feedback = feedbackFor(outcome.verdict, lines, hints);
      trace("feedback", { draft, hints, feedback });
      for (const hint of hints) log(`           hint: ${hint}`);
      messages.splice(2, 2, { role: "assistant", content: code || "(no RTL)" }, { role: "user", content: feedback });
    }
  }

  // 5. Independent judge (same for both arms).
  if (final) outcome = judgeFinal(final, task, dir);
  trace("verdict", outcome);
  return { task: task.id, mode, skills: loaded, verdict: outcome.verdict, detail: outcome.detail, modelCalls, elapsedMs: Date.now() - started };
}
