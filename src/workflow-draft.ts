import { readReply, type ServerConfig } from "./model.ts";
import { COMMAND_NAME_RE, loadProjectConfig, type ProjectCommand } from "./project.ts";
import type { CommandStep, DraftNewCommand, DraftWorkflowResponse, PlanWorkflowResponse, Workflow, WorkflowPlanMessage } from "./shared/api.ts";
import { validateWorkflow } from "./workflow.ts";

export interface DraftAgentSummary {
	id: string;
	name: string;
	tools: string[];
	skills: string[];
}

export interface DraftWorkflowInput {
	goal: string;
	folder: string;
	servers: Record<string, ServerConfig>;
	draftServer?: string;
	sessionServer?: string;
	agents: DraftAgentSummary[];
	examples: Workflow[];
	fetchFn?: typeof fetch;
	signal?: AbortSignal;
}

const MAX_PROMPT_CHARS = 24000; // ~8k tokens

const SYSTEM_PROMPT = [
	"You draft Agent Bench workflow JSON from a user goal.",
	"Reply with valid JSON only. Do not include explanations or markdown prose.",
	"",
	"Workflow JSON format:",
	"- id: string (lowercase slug using a-z, 0-9, -, _)",
	"- name: string (short human title)",
	"- description: optional string",
	"- task: string (default task text for {task})",
	"- vars: object mapping variable names to string values, used as {name} placeholders",
	"- protect: optional string[] of file paths no agent step may edit",
	"- steps: non-empty array of step objects, each with:",
	"  - id: unique string",
	"  - name: short step title",
	"  - enabled?: boolean, pause?: boolean, once?: boolean, afterFailure?: boolean, parallel?: string",
	"  - onFail?: { goTo: \"<earlier step id>\", maxRounds: <integer >= 1> }",
	"  Step types:",
	"  1) type: \"agent\" — agent: \"<agent id>\", task: \"...\" (may use {task} and {name}), optional skills?: string[], protect?: string[], maxTurns?: number, maxSeconds?: number, temperature?: number, tools?: string[], retry?: { task?, skills?, protect?, maxTurns?, maxSeconds? }",
	"  2) type: \"command\" — projectCommand: \"<command name>\", optional timeoutSec?: number",
	"",
	"If the goal needs a shell command that is not in project.json, invent a short lowercase name (^[a-z][a-z0-9_-]{0,31}$), use it in projectCommand, and return:",
	"{ \"workflow\": { ... }, \"newCommands\": [{ \"name\": \"...\", \"command\": \"...\", \"description\": \"...\" }] }",
	"Otherwise return the workflow object directly (or { \"workflow\": { ... }, \"newCommands\": [] }).",
].join("\n");

export function pickDraftServer(
	servers: Record<string, ServerConfig>,
	draftServer?: string,
	sessionServer?: string,
): { id: string; server: ServerConfig; notice?: string } {
	if (draftServer && servers[draftServer]) {
		return { id: draftServer, server: servers[draftServer]! };
	}
	const notice = "Set a big model for drafts in config (draftServer)";
	if (sessionServer && servers[sessionServer]) {
		return { id: sessionServer, server: servers[sessionServer]!, notice };
	}
	const first = Object.entries(servers)[0];
	if (!first) throw new Error("No model servers are configured in config.json.");
	return { id: first[0], server: first[1], notice };
}

export function stripCodeFences(raw: string): string {
	const trimmed = raw.trim();
	const match = /^```(?:json)?\s*\r?\n([\s\S]*?)\r?\n?```\s*$/i.exec(trimmed);
	return (match ? match[1]! : trimmed).trim();
}

export function pickExampleWorkflows(goal: string, examples: readonly Workflow[], limit = 2): Workflow[] {
	const words = new Set(goal.toLowerCase().split(/[^a-z0-9_-]+/).filter((w) => w.length >= 2));
	const wantsCommand = /\b(sim|simulate|test|lint|build|synth|compile|check|fix|retry|hls|vivado|script|plot|run)\b/i.test(goal);
	const wantsRetry = /\b(fix|retry|until|pass|loop|fail)\b/i.test(goal);
	const scored = examples.map((wf, idx) => {
		let score = 0;
		const hasCommand = wf.steps.some((s) => s.type === "command");
		const hasOnFail = wf.steps.some((s) => Boolean(s.onFail));
		if (wantsCommand && hasCommand) score += 4;
		if (wantsRetry && hasOnFail) score += 3;
		const hay = `${wf.id} ${wf.name} ${wf.description ?? ""}`.toLowerCase();
		for (const word of words) {
			if (hay.includes(word)) score += 2;
		}
		if (wf.group === "starters") score += 1;
		return { wf, score, idx };
	});
	scored.sort((a, b) => b.score - a.score || a.idx - b.idx);
	return scored.slice(0, limit).map((item) => item.wf);
}

function projectAndAgents(input: {
	projectCommands: readonly ProjectCommand[];
	agents: readonly DraftAgentSummary[];
}): string {
	const commandLines = input.projectCommands.length
		? input.projectCommands.map((c) => `- ${c.name}: ${c.label} — \`${c.run}\``).join("\n")
		: "- (none defined in project.json)";
	const agentLines = input.agents.length
		? input.agents.map((a) => {
			const skills = a.skills.length ? ` | skills: ${a.skills.join(", ")}` : "";
			return `- ${a.id} (${a.name}): tools: ${a.tools.join(", ") || "none"}${skills}`;
		}).join("\n")
		: "- (none)";

	return [
		"Project commands (project.json):",
		commandLines,
		"",
		"Available agents:",
		agentLines,
	].join("\n");
}

export function buildDraftPrompt(input: {
	goal: string;
	projectCommands: readonly ProjectCommand[];
	agents: readonly DraftAgentSummary[];
	examples: readonly Workflow[];
}): string {
	const base = `Goal: ${input.goal.trim()}\n\n${projectAndAgents(input)}`;
	const picked = pickExampleWorkflows(input.goal, input.examples, 2);
	const exampleBlocks: string[] = [];
	let totalLen = SYSTEM_PROMPT.length + base.length;
	for (const ex of picked) {
		const { group: _group, ...clean } = ex;
		const block = `Example (${clean.id}):\n${JSON.stringify(clean, null, 2)}`;
		if (totalLen + block.length + 32 > MAX_PROMPT_CHARS) continue;
		exampleBlocks.push(block);
		totalLen += block.length + 2;
	}
	return exampleBlocks.length ? `${base}\n\nExample workflows:\n${exampleBlocks.join("\n\n")}` : base;
}

function slugify(value: string, fallback: string): string {
	const slug = value.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48);
	return slug && /^[a-z0-9]/.test(slug) ? slug : fallback;
}

function sanitizeCommandName(value: string): string {
	const clean = value.toLowerCase().replace(/[^a-z0-9_-]+/g, "_").replace(/^[^a-z]+/, "").slice(0, 32);
	return COMMAND_NAME_RE.test(clean) ? clean : "custom_cmd";
}

export function parseAndValidateDraft(
	raw: string,
	ctx: {
		goal: string;
		projectCommands: readonly ProjectCommand[];
		knownAgents: ReadonlySet<string>;
		knownServers: ReadonlySet<string>;
		defaultServer: string;
	},
): { ok: true; workflow: Workflow; newCommands: DraftNewCommand[] } | { ok: false; errors: string[] } {
	const cleaned = stripCodeFences(raw);
	let parsed: unknown;
	try {
		parsed = JSON.parse(cleaned);
	} catch (error) {
		return { ok: false, errors: [`Invalid JSON: ${(error as Error).message}`] };
	}
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
		return { ok: false, errors: ["The reply must be a JSON object."] };
	}
	const root = parsed as Record<string, unknown>;
	const rawWf = (root.workflow && typeof root.workflow === "object" && !Array.isArray(root.workflow))
		? root.workflow as Record<string, unknown>
		: root;

	const rawNewCmds = Array.isArray(root.newCommands) ? root.newCommands : [];
	const declaredNewCmds = new Map<string, DraftNewCommand>();
	for (const entry of rawNewCmds) {
		if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
		const obj = entry as Record<string, unknown>;
		const name = typeof obj.name === "string" ? obj.name.trim() : "";
		const command = typeof obj.command === "string" ? obj.command.trim() : "";
		const description = typeof obj.description === "string" ? obj.description.trim() : name;
		if (name && command) declaredNewCmds.set(name, { name, command, description: description || name });
	}

	const name = typeof rawWf.name === "string" && rawWf.name.trim() ? rawWf.name.trim() : "Draft workflow";
	const id = typeof rawWf.id === "string" && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(rawWf.id)
		? rawWf.id
		: slugify(name, "draft-workflow");
	const task = typeof rawWf.task === "string" ? rawWf.task : ctx.goal;
	const vars: Record<string, string> = {};
	if (rawWf.vars && typeof rawWf.vars === "object" && !Array.isArray(rawWf.vars)) {
		for (const [k, v] of Object.entries(rawWf.vars as Record<string, unknown>)) {
			if (typeof v === "string") vars[k] = v;
		}
	}
	if (!Array.isArray(rawWf.steps)) {
		return { ok: false, errors: ["Workflow \"steps\" must be an array."] };
	}

	const existingCommands = new Set(ctx.projectCommands.map((c) => c.name));
	const usedNewCommands = new Map<string, DraftNewCommand>();
	const extraErrors: string[] = [];
	const steps = structuredClone(rawWf.steps) as Workflow["steps"];

	for (const step of steps) {
		if (!step || typeof step !== "object") continue;
		if (step.type === "agent") {
			if (ctx.knownAgents.size > 0 && (!step.agent || !ctx.knownAgents.has(step.agent))) {
				extraErrors.push(`Step "${step.id ?? "?"}" uses unknown agent "${step.agent ?? ""}".`);
			}
			continue;
		}
		if (step.type !== "command") continue;
		const cmdStep = step as CommandStep;
		const inlineList = Array.isArray(cmdStep.command) ? cmdStep.command.filter((x) => typeof x === "string" && x.trim()) : [];
		const inlineText = inlineList.join(" ").trim();
		const projName = typeof cmdStep.projectCommand === "string" ? cmdStep.projectCommand.trim() : "";

		if (projName) {
			if (existingCommands.has(projName)) {
				delete cmdStep.command;
			} else {
				const declared = declaredNewCmds.get(projName);
				const cmdText = declared?.command || inlineText;
				if (!cmdText) {
					extraErrors.push(`Step "${cmdStep.id}" uses unknown projectCommand "${projName}" without a command definition in newCommands.`);
				} else if (!COMMAND_NAME_RE.test(projName)) {
					extraErrors.push(`New command name "${projName}" must match ${COMMAND_NAME_RE.source}.`);
				} else {
					usedNewCommands.set(projName, {
						name: projName,
						command: cmdText,
						description: declared?.description || cmdStep.name || projName,
					});
					delete cmdStep.command;
				}
			}
		} else if (inlineText && !(inlineList.length === 1 && inlineList[0] === "problem-check")) {
			let newName = sanitizeCommandName(cmdStep.id || cmdStep.name || "custom_cmd");
			while (existingCommands.has(newName) || (usedNewCommands.has(newName) && usedNewCommands.get(newName)!.command !== inlineText)) {
				newName = sanitizeCommandName(`${newName}_1`);
			}
			cmdStep.projectCommand = newName;
			delete cmdStep.command;
			usedNewCommands.set(newName, {
				name: newName,
				command: inlineText,
				description: cmdStep.name || newName,
			});
		}
	}

	const workflow: Workflow = {
		id,
		name,
		...(typeof rawWf.description === "string" && rawWf.description.trim() ? { description: rawWf.description.trim() } : {}),
		...(Array.isArray(rawWf.protect) ? { protect: rawWf.protect.filter((p): p is string => typeof p === "string") } : {}),
		task,
		vars,
		steps,
	};

	const validationErrors = validateWorkflow(workflow, ctx.knownServers, ctx.defaultServer);
	const errors = [...extraErrors, ...validationErrors];
	if (errors.length > 0) return { ok: false, errors };
	return { ok: true, workflow, newCommands: [...usedNewCommands.values()] };
}

async function callDraftModel(
	server: ServerConfig,
	messages: { role: "system" | "user" | "assistant"; content: string }[],
	fetchFn: typeof fetch,
	signal?: AbortSignal,
): Promise<string> {
	const timeout = AbortSignal.timeout((server.seconds ?? 120) * 1000);
	const combinedSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
	const response = await fetchFn(`${server.baseUrl.replace(/\/+$/, "")}/chat/completions`, {
		method: "POST",
		signal: combinedSignal,
		headers: {
			"content-type": "application/json",
			...(server.apiKey ? { authorization: `Bearer ${server.apiKey}` } : {}),
		},
		body: JSON.stringify({
			...server.extra,
			model: server.model,
			stream: false,
			...(server.temperature !== undefined ? { temperature: server.temperature } : {}),
			messages,
		}),
	});
	if (!response.ok) {
		throw new Error(`Model server answered ${response.status}: ${(await response.text().catch(() => "")).slice(0, 300)}`);
	}
	const reply = await readReply(response);
	return reply.text;
}

export async function planWorkflow(input: Omit<DraftWorkflowInput, "goal"> & {
	messages: WorkflowPlanMessage[];
	context?: string;
}): Promise<PlanWorkflowResponse> {
	const picked = pickDraftServer(input.servers, input.draftServer, input.sessionServer);
	const project = await loadProjectConfig(input.folder);
	const available = projectAndAgents({
		projectCommands: project.config.commands,
		agents: input.agents,
	});
	const examples = pickExampleWorkflows(input.messages.map((message) => message.content).join(" "), input.examples);
	const context = [available, ...examples.map((example) => `Existing workflow: ${example.name} (${example.id})`)].join("\n\n");
	const reply = (await callDraftModel(picked.server, [
		{ role: "system", content: [
			"Help the user plan an Agent Bench workflow. Give concise advice and ask for missing decisions.",
			"Suggest steps, existing agents and project commands, required inputs and outputs, and how to verify success.",
			"Identify missing commands or files explicitly. Only describe the plan in prose. Do not generate workflow JSON, execute commands, edit files, or claim that a draft was built.",
		].join("\n\n") },
		...input.messages.map((message, index) => index === 0 ? {
			...message,
			content: `${context}\n\n${input.context ? `Current workflow for reference:\n${input.context}\n\n` : ""}User request:\n${message.content}`,
		} : message),
	], input.fetchFn ?? fetch, input.signal)).trim();
	if (!reply) throw new Error("The planning model returned an empty reply.");
	return { reply, server: picked.id };
}

export async function draftWorkflow(input: DraftWorkflowInput): Promise<DraftWorkflowResponse> {
	const goal = input.goal.trim();
	if (!goal) throw new Error("Goal must not be empty.");
	const picked = pickDraftServer(input.servers, input.draftServer, input.sessionServer);
	const project = await loadProjectConfig(input.folder);
	const userPrompt = buildDraftPrompt({
		goal,
		projectCommands: project.config.commands,
		agents: input.agents,
		examples: input.examples,
	});
	const fetchFn = input.fetchFn ?? fetch;
	const ctx = {
		goal,
		projectCommands: project.config.commands,
		knownAgents: new Set(input.agents.map((a) => a.id)),
		knownServers: new Set(Object.keys(input.servers)),
		defaultServer: picked.id,
	};

	const messages: { role: "system" | "user" | "assistant"; content: string }[] = [
		{ role: "system", content: SYSTEM_PROMPT },
		{ role: "user", content: userPrompt },
	];
	const firstRaw = await callDraftModel(picked.server, messages, fetchFn, input.signal);
	const firstCheck = parseAndValidateDraft(firstRaw, ctx);
	if (firstCheck.ok) {
		return {
			ok: true,
			workflow: firstCheck.workflow,
			newCommands: firstCheck.newCommands,
			server: picked.id,
			...(picked.notice ? { notice: picked.notice } : {}),
		};
	}

	messages.push({ role: "assistant", content: firstRaw });
	messages.push({
		role: "user",
		content: `Fix these errors and reply with valid JSON only:\n${firstCheck.errors.map((e) => `- ${e}`).join("\n")}`,
	});
	const secondRaw = await callDraftModel(picked.server, messages, fetchFn, input.signal);
	const secondCheck = parseAndValidateDraft(secondRaw, ctx);
	if (secondCheck.ok) {
		return {
			ok: true,
			workflow: secondCheck.workflow,
			newCommands: secondCheck.newCommands,
			server: picked.id,
			...(picked.notice ? { notice: picked.notice } : {}),
		};
	}

	return {
		ok: false,
		errors: secondCheck.errors,
		raw: secondRaw,
		server: picked.id,
		...(picked.notice ? { notice: picked.notice } : {}),
	};
}
