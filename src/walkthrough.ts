import type { SessionEvent } from "./shared/api.ts";

export interface WalkthroughFile {
	path: string;
	added: number;
	removed: number;
}

export interface WalkthroughCheck {
	tool: string;
	target: string;
	passed: boolean;
	error?: string;
	ranBeforeLastEdit?: boolean;
	editedAfter?: string;
}

export interface WalkthroughEvent {
	type: "walkthrough";
	id: string;
	branch?: string;
	files: WalkthroughFile[];
	checks: WalkthroughCheck[];
	modelCalls: number;
	toolCalls: number;
	seconds: number;
	tokensPerSec?: number;
	model?: string;
}

export interface BuildWalkthroughInput {
	id: string;
	events: readonly SessionEvent[];
	modelCalls: number;
	seconds: number;
	tokensPerSec?: number;
	model?: string;
	checkTools?: ReadonlySet<string>;
}

const CHECK_TOOLS = new Set(["compile", "lint", "synth", "run_sim", "terminal-free"]);
const EDIT_TOOLS = new Set(["write_file", "replace_lines", "update_notes"]);

function firstErrorLine(result: string): string | undefined {
	const lines = result.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
	if (!lines.length) return undefined;
	return lines.find((line) => /\berror\b/i.test(line)) ?? lines[0];
}

/** Builds a walkthrough summary from a single turn's events without calling a model. */
export function buildWalkthrough(input: BuildWalkthroughInput): WalkthroughEvent | null {
	const steps = input.events.filter((e): e is Extract<SessionEvent, { type: "step" }> => e.type === "step");
	if (steps.length === 0) return null;

	const proposalsById = new Map<string, Extract<SessionEvent, { type: "proposal" }>>();
	for (const event of input.events) {
		if (event.type === "proposal") proposalsById.set(event.id, event);
	}

	const fileMap = new Map<string, WalkthroughFile>();
	const addFileDelta = (filePath: string, added: number, removed: number) => {
		const existing = fileMap.get(filePath);
		if (existing) {
			existing.added += added;
			existing.removed += removed;
		} else {
			fileMap.set(filePath, { path: filePath, added, removed });
		}
	};

	let lastEditIndex = -1;
	let lastEditPath = "";
	for (let i = 0; i < steps.length; i++) {
		const step = steps[i]!;
		if (!EDIT_TOOLS.has(step.tool) || step.status !== "ok") continue;
		const proposal = proposalsById.get(step.id);
		if (proposal && proposal.state !== "accepted") continue;
		const editedPath = proposal?.path ?? step.target;
		if (step.tool !== "update_notes" && editedPath) {
			lastEditIndex = i;
			lastEditPath = editedPath;
		}
		if (proposal && proposal.state === "accepted") {
			let added = 0;
			let removed = 0;
			for (const line of proposal.diff) {
				if (line.kind === "add") added++;
				else if (line.kind === "del") removed++;
			}
			addFileDelta(proposal.path, added, removed);
		} else if (step.target) {
			addFileDelta(step.target, 0, 0);
		}
	}

	const checks: WalkthroughCheck[] = [];
	for (let i = 0; i < steps.length; i++) {
		const step = steps[i]!;
		if (!(CHECK_TOOLS.has(step.tool) || input.checkTools?.has(step.tool)) || step.status === "running" || step.status === "waiting") continue;
		const passed = step.status === "ok";
		const error = passed ? undefined : firstErrorLine(step.result);
		const stale = lastEditIndex > i;
		checks.push({
			tool: step.tool,
			target: step.target,
			passed,
			...(error ? { error } : {}),
			...(stale ? { ranBeforeLastEdit: true, editedAfter: lastEditPath } : {}),
		});
	}

	const out: WalkthroughEvent = {
		type: "walkthrough",
		id: input.id,
		files: [...fileMap.values()],
		checks,
		modelCalls: input.modelCalls,
		toolCalls: steps.length,
		seconds: Math.round(Math.max(0, input.seconds) * 10) / 10,
	};
	if (input.tokensPerSec !== undefined && Number.isFinite(input.tokensPerSec) && input.tokensPerSec > 0) {
		out.tokensPerSec = Math.round(input.tokensPerSec * 10) / 10;
	}
	if (input.model) out.model = input.model;
	return out;
}
