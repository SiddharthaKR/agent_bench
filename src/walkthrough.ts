import type { SessionEvent, VerificationKind, VerificationSummary } from "./shared/api.ts";
import { buildToolVerification, defaultRequiredChecks, type ToolCheckInput } from "./fpga/evidence.ts";

/** Code a check (test, build, compile, simulation) can verify; a page or note such as index.html is not. */
export const SOURCE_FILE_RE = /\.(?:[cm]?[jt]sx?|py|rs|go|java|kt|kts|c|cc|cpp|cxx|h|hh|hpp|v|sv|vh|svh|vhd|vhdl|tcl|sh|bash)$/i;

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
	verification: "passed" | "failed" | "stale" | "not-run" | "not-applicable";
	evidence?: VerificationSummary;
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
	/** From project.json; defaults to compile+simulation for RTL edits. */
	requiredChecks?: readonly VerificationKind[];
	checkpoint?: string;
}

const CHECK_TOOLS = new Set(["compile", "lint", "synth", "run_sim", "terminal-free"]);
const EDIT_TOOLS = new Set(["write_file", "replace_lines", "update_notes"]);
const CHECK_SHELL_CALL_RE = /(?:npm\s+(?:run\s+)?(?:test|build|lint|typecheck|check)|npx\s+(?:vitest|tsc|eslint)|pytest|python\s+-m\s+(?:pytest|unittest)|cargo\s+(?:test|check|build|clippy)|go\s+(?:test|build|vet)|make(?:\s|$)|cmake\s+--build|ctest|iverilog|verilator|vvp|vivado\b)/i;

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
	const evidenceInputs: ToolCheckInput[] = [];
	for (let i = 0; i < steps.length; i++) {
		const step = steps[i]!;
		const isCheck = CHECK_TOOLS.has(step.tool) || input.checkTools?.has(step.tool)
			|| (step.tool === "run_shell" && CHECK_SHELL_CALL_RE.test(step.call));
		if (!isCheck || step.status === "running" || step.status === "waiting") continue;
		const passed = step.status === "ok";
		const error = passed ? undefined : firstErrorLine(step.result);
		const stale = lastEditIndex > i;
		const call = step.call.trim();
		evidenceInputs.push({ tool: step.tool, target: step.target, passed, ...(error ? { error } : {}), ...(stale ? { ranBeforeLastEdit: true } : {}), output: step.result, ...(call ? { command: call } : {}) });
		checks.push({
			tool: step.tool,
			target: step.target,
			passed,
			...(error ? { error } : {}),
			...(stale ? { ranBeforeLastEdit: true, editedAfter: lastEditPath } : {}),
		});
	}

	// No card for a turn that only wrote pages or notes (an index.html from a plain chat): nothing ran, nothing is required.
	const required = input.requiredChecks ?? defaultRequiredChecks([...fileMap.keys()]);
	const needsVerification = checks.length > 0 || (fileMap.size > 0 && (required.length > 0 || [...fileMap.keys()].some((file) => SOURCE_FILE_RE.test(file))));
	const out: WalkthroughEvent = {
		type: "walkthrough",
		id: input.id,
		files: [...fileMap.values()],
		checks,
		verification: needsVerification ? verificationState([...fileMap.values()], checks) : "not-applicable",
		...(needsVerification ? { evidence: buildToolVerification(fileMap.size > 0, evidenceInputs, required, { changedFiles: [...fileMap.keys()], ...(input.checkpoint ? { checkpoint: input.checkpoint } : {}) }) } : {}),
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

function verificationState(files: readonly WalkthroughFile[], checks: readonly WalkthroughCheck[]): WalkthroughEvent["verification"] {
	if (files.length === 0) return "not-applicable";
	const fresh = checks.filter((check) => !check.ranBeforeLastEdit);
	if (fresh.length === 0) return checks.length > 0 ? "stale" : "not-run";
	const latest = new Map<string, WalkthroughCheck>();
	for (const check of fresh) latest.set(`${check.tool}\0${check.target}`, check);
	return [...latest.values()].every((check) => check.passed) ? "passed" : "failed";
}
