import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import type { ServerConfig } from "./model.ts";
import type { SessionEvent } from "./shared/api.ts";
import { cleanSkillName, isValidSkillName } from "./skill-import.ts";
import { loadSkills } from "./skills.ts";
import { canProposeSkill } from "./shared/skill-learning.ts";
export { hasRecoveredCheck } from "./shared/skill-learning.ts";

const CHECK_TOOLS = new Set(["compile", "lint", "synth", "run_sim", "terminal-free"]);
const EDIT_TOOLS = new Set(["write_file", "replace_lines", "edit_text"]);

export interface TurnLearningContext {
	failingOutput: string;
	fixSummary: string;
	passingOutput: string;
}

export interface LearnedSkillDraft {
	name: string;
	description: string;
	text: string;
}

export function extractTurnLearningContext(
	events: readonly SessionEvent[],
	walkthroughId?: string,
): TurnLearningContext | null {
	let end = events.length;
	if (walkthroughId) {
		const idx = events.findIndex((e) => (e as { type: string; id?: string }).type === "walkthrough" && (e as { id?: string }).id === walkthroughId);
		if (idx >= 0) end = idx;
	}
	let start = 0;
	for (let i = end - 1; i >= 0; i--) {
		if (events[i]!.type === "user") {
			start = i + 1;
			break;
		}
	}
	const turnEvents = events.slice(start, end);
	const steps = turnEvents.filter((e): e is Extract<SessionEvent, { type: "step" }> => e.type === "step");
	const proposals = new Map<string, Extract<SessionEvent, { type: "proposal" }>>();
	for (const event of turnEvents) {
		if (event.type === "proposal") proposals.set(event.id, event);
	}

	let firstFailIdx = -1;
	let passIdx = -1;
	for (let i = steps.length - 1; i > 0; i--) {
		if (CHECK_TOOLS.has(steps[i]!.tool) && steps[i]!.status === "ok") {
			const pass = steps[i]!;
			firstFailIdx = steps.findIndex((step, index) => index < i && step.status === "error" && step.tool === pass.tool && step.target === pass.target);
			if (firstFailIdx >= 0) {
				passIdx = i;
				break;
			}
		}
	}
	if (passIdx < 0) return null;

	const failingStep = steps[firstFailIdx]!;
	const passingStep = steps[passIdx]!;
	const edits: string[] = [];
	for (let i = firstFailIdx + 1; i < passIdx; i++) {
		const step = steps[i]!;
		if (!EDIT_TOOLS.has(step.tool) || step.status !== "ok") continue;
		const proposal = proposals.get(step.id);
		if (proposal) {
			const diffLines = proposal.diff
				.filter((line) => line.kind !== "same")
				.map((line) => `${line.kind === "add" ? "+" : "-"} ${line.text}`)
				.slice(0, 30);
			edits.push(`${proposal.path}:\n${diffLines.join("\n")}`);
		} else if (step.call) {
			edits.push(step.call.slice(0, 400));
		}
	}

	return {
		failingOutput: `${failingStep.tool} (${failingStep.target}):\n${failingStep.result.slice(0, 1200)}`,
		fixSummary: edits.join("\n\n").slice(0, 1500) || "(no file diff recorded)",
		passingOutput: `${passingStep.tool} (${passingStep.target}):\n${passingStep.result.slice(0, 600)}`,
	};
}

export function buildSkillDraftPrompt(context: TurnLearningContext): string {
	return [
		"Draft a reusable engineering skill from this recovered check.",
		"Reply with JSON only: {\"name\": \"lowercase-hyphen-name\", \"description\": \"one-line description of when to load it\", \"rule\": \"at most 200 words of general rule, not about specific project file names\"}.",
		"",
		"Failing check:",
		context.failingOutput,
		"",
		"Change that fixed it:",
		context.fixSummary,
		"",
		"Passing check:",
		context.passingOutput,
	].join("\n");
}

function parseDraftJson(raw: string): { name: string; description: string; rule: string } {
	const cleaned = raw.replace(/^\s*<think>[\s\S]*?<\/think>/, "").trim();
	const jsonMatch = /\{[\s\S]*\}/.exec(cleaned);
	if (!jsonMatch) throw new Error("Model did not return JSON for the skill draft.");
	const parsed = JSON.parse(jsonMatch[0]) as Record<string, unknown>;
	const name = cleanSkillName(String(parsed.name ?? "learned-skill"));
	const description = String(parsed.description ?? "").replace(/\s+/g, " ").trim();
	const rule = String(parsed.rule ?? "").trim();
	if (!description || !rule) throw new Error("Skill draft is missing description or rule.");
	const words = rule.split(/\s+/);
	const cappedRule = words.length > 200 ? words.slice(0, 200).join(" ") : rule;
	return { name, description, rule: cappedRule };
}

export async function proposeSkillFromTurn(input: {
	events: readonly SessionEvent[];
	walkthroughId?: string;
	sessionId: string;
	turn: number;
	server: ServerConfig;
	fetchFn?: typeof fetch;
}): Promise<LearnedSkillDraft> {
	const walkthrough = input.walkthroughId
		? input.events.find(event => event.type === "walkthrough" && event.id === input.walkthroughId)
		: [...input.events].reverse().find(event => event.type === "walkthrough");
	if (!walkthrough || walkthrough.type !== "walkthrough" || !canProposeSkill(walkthrough)
		|| (walkthrough.turn !== undefined && walkthrough.turn !== input.turn)) {
		throw new Error("Only a successfully verified workflow with a current recovered check can propose a skill.");
	}
	const context = extractTurnLearningContext(input.events, walkthrough.id);
	if (!context) throw new Error("No failing check that later passed in this turn.");
	const fetchFn = input.fetchFn ?? fetch;
	const response = await fetchFn(`${input.server.baseUrl.replace(/\/+$/, "")}/chat/completions`, {
		method: "POST",
		signal: AbortSignal.timeout((input.server.seconds ?? 120) * 1000),
		headers: {
			"content-type": "application/json",
			...(input.server.apiKey ? { authorization: `Bearer ${input.server.apiKey}` } : {}),
		},
		body: JSON.stringify({
			...input.server.extra,
			model: input.server.model,
			stream: false,
			...(input.server.temperature !== undefined ? { temperature: input.server.temperature } : {}),
			messages: [
				{ role: "system", content: "You write concise, general engineering rules as JSON." },
				{ role: "user", content: buildSkillDraftPrompt(context) },
			],
		}),
	});
	if (!response.ok) {
		throw new Error(`Model server answered ${response.status}: ${(await response.text().catch(() => "")).slice(0, 300)}`);
	}
	const data = (await response.json()) as { choices?: { message?: { content?: string } }[] };
	const content = data.choices?.[0]?.message?.content ?? "";
	const draft = parseDraftJson(content);
	return {
		name: draft.name,
		description: draft.description,
		text: `<!-- learned: session ${input.sessionId}, turn ${input.turn} -->\n\n${draft.rule}`,
	};
}

/** Where saved skills go: the user's shared skill folder, read by every agent and kept across app reinstalls. */
export function learnedSkillsDir(): string {
	return path.join(homedir(), ".agents", "skills");
}

export async function saveLearnedSkill(agentDir: string, draft: LearnedSkillDraft, skillsDir = learnedSkillsDir()): Promise<void> {
	if (!isValidSkillName(draft.name)) {
		throw new Error(`Invalid skill name "${draft.name}". Use 1 to 64 lowercase letters, digits, or dashes.`);
	}
	const description = draft.description.replace(/\r?\n/g, " ").trim();
	if (!description) throw new Error("Skill description must not be empty.");
	const agentJsonPath = path.join(agentDir, "agent.json");
	const agentFile = JSON.parse(await readFile(agentJsonPath, "utf8")) as { skills?: string[] };
	if (!Array.isArray(agentFile.skills)) {
		const existing = await loadSkills(agentDir);
		agentFile.skills = existing.map((s) => s.name).filter((n) => n !== draft.name);
	} else {
		agentFile.skills = agentFile.skills.filter((n) => n !== draft.name);
	}
	await mkdir(skillsDir, { recursive: true });
	const skillPath = path.join(skillsDir, `${draft.name}.md`);
	await writeFile(skillPath, `---\nname: ${draft.name}\ndescription: ${description}\nalways: false\n---\n\n${draft.text.trim()}\n`, "utf8");
	await writeFile(agentJsonPath, JSON.stringify(agentFile, null, "\t") + "\n", "utf8");
}
