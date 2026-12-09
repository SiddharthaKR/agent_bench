// Skills: short Verilog guides added to the prompt (raw, harness or both arms of compare).
//
// Each skill is a Markdown file in skills/ with a small header:
//   ---
//   name: reset-and-state
//   description: one line
//   match: \breset\b|state machine      <- regex tested against the spec (case-insensitive)
//   ---
//   guide text...
//
// Two ways to give skills to the model:
//
// PRELOADED: the harness puts the guides in the prompt before the model starts.
//   --skills auto        every skill whose `match` fits the spec
//   --skills all         every skill
//   --skills a,b         exactly these skills
//
// ON DEMAND: the prompt lists the skills (name + one line); the model may reply
// "SKILL: <name>" to read one before it writes code (at most 2 per draft).
//   --skills ondemand    offer every skill in skills/
//
// (omit --skills)        no skills, the default
//
// The guides come from Agent Bench (agents/fpga/skills/). Picking them from the
// spec text is how Agent Bench experiment C chose skills. In Agent Bench, skills
// did not give a measurable gain on VerilogEval with Gemma 4 E4B, so they are off
// by default here. Try them on your model with `compare` and `--repeat 3`.
// To add your own skill, drop a new .md file with the same header into skills/.

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SKILLS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "skills");

export function loadSkills(dir = SKILLS_DIR) {
  return readdirSync(dir).filter(f => f.endsWith(".md")).sort().map(file => {
    const text = readFileSync(path.join(dir, file), "utf8").replace(/\r\n?/g, "\n");
    const head = text.match(/^---\n([\s\S]*?)\n---\n/);
    if (!head) throw new Error(`skills/${file} needs a --- header with name and match.`);
    const field = key => head[1].match(new RegExp(`^${key}:\\s*(.*)$`, "m"))?.[1].trim() ?? "";
    const name = field("name") || file.replace(/\.md$/, "");
    const pattern = field("match");
    return { name, description: field("description"), match: pattern ? new RegExp(pattern, "i") : null, body: text.slice(head[0].length).trim() };
  });
}

// Returns the skills to use for one spec. `choice` is the --skills value.
export function pickSkills(choice, spec, skills = loadSkills()) {
  if (!choice || choice === "ondemand") return [];
  if (choice === "all") return skills;
  if (choice === "auto") return skills.filter(s => s.match?.test(spec));
  const names = choice.split(",").map(s => s.trim()).filter(Boolean);
  const unknown = names.filter(n => !skills.some(s => s.name === n));
  if (unknown.length) throw new Error(`Unknown skill ${unknown.join(", ")}. Available: ${skills.map(s => s.name).join(", ")}, or auto, all, ondemand.`);
  return skills.filter(s => names.includes(s.name));
}

export function skillText(picked) {
  return picked.map(s => `\n## Skill: ${s.name}\n${s.body}\n`).join("");
}

// On demand: the skills the model may ask for, and how the prompt offers them.
export function skillMenu(choice, skills = loadSkills()) {
  return choice === "ondemand" ? skills : [];
}

export function menuText(menu) {
  if (!menu.length) return "";
  return "\nSkill guides you can read before writing code:\n"
    + menu.map(s => `- ${s.name}: ${s.description}`).join("\n")
    + "\nTo read one, reply with only the line  SKILL: <name>  and nothing else. Ask only if the task needs it; otherwise answer directly.\n";
}

// Returns the requested skill name if the reply is a skill request, else "".
export function skillRequest(reply) {
  return reply.match(/^\s*SKILL:\s*([\w.-]+)\s*$/m)?.[1] ?? "";
}
