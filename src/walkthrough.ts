import type { SessionEvent, TurnVerdict, VerificationKind, VerificationSummary } from "./shared/api.ts";
import { isInconclusiveSim, simOutcomeFromText } from "./fpga/tool-output.ts";
import { FILE_EDIT_TOOLS } from "./tools/file_changes.ts";
import { tclCheckRan } from "./tools/tcl_check.ts";
import { buildToolVerification, defaultRequiredChecks, turnVerdict, type ToolCheckInput } from "./fpga/evidence.ts";

/** Code a check (test, build, compile, simulation) can verify; a page or note such as index.html is not. */
export const SOURCE_FILE_RE = /\.(?:[cm]?[jt]sx?|py|rs|go|java|kt|kts|c|cc|cpp|cxx|h|hh|hpp|v|sv|vh|svh|vhd|vhdl|xdc|sdc|tcl|sh|bash)$/i;

export interface WalkthroughFile {
	path: string;
	added: number;
	removed: number;
}

export interface WalkthroughCheck {
	tool: string;
	target: string;
	passed: boolean;
	/** The check neither passed nor failed the design (no effective checks, timeout, tool missing). Shown as not verified. */
	incomplete?: boolean;
	error?: string;
	ranBeforeLastEdit?: boolean;
	editedAfter?: string;
}

/** One line per check for a commit message: the same word the card and verdict use. */
export function checkLine(c: WalkthroughCheck): string {
	return `${c.incomplete ? "INCOMPLETE" : c.passed ? "PASS" : "FAIL"} ${c.tool}${c.target ? ` (${c.target})` : ""}${c.error && !c.incomplete ? `: ${c.error}` : ""}`;
}

export interface WalkthroughEvent {
	type: "walkthrough";
	id: string;
	branch?: string;
	files: WalkthroughFile[];
	checks: WalkthroughCheck[];
	verification: TurnVerdict["state"];
	/** The one verdict; `verification` is its state. */
	verdict?: TurnVerdict;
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
	/** What the turn's answer reports as not done (reported cases not simulated, a requested change not made): never "passed". */
	open?: readonly string[];
}

const CHECK_TOOLS = new Set(["compile", "lint", "synth", "run_sim", "vivado_build", "vivado_job", "terminal-free"]);
const EDIT_TOOLS = FILE_EDIT_TOOLS;
const CHECK_SHELL_CALL_RE = /(?:npm\s+(?:run\s+)?(?:test|build|lint|typecheck|check)|npx\s+(?:vitest|tsc|eslint)|pytest|python\s+-m\s+(?:pytest|unittest)|cargo\s+(?:test|check|build|clippy)|go\s+(?:test|build|vet)|make(?:\s|$)|cmake\s+--build|ctest|iverilog|verilator|vvp|vivado\b)/i;

/** Files a check used: the ones the tool recorded at execution, else the call's own file arguments. Never inferred from prose. */
function checkInputs(step: Extract<SessionEvent, { type: "step" }>): string[] | undefined {
	if (step.tool !== "compile" && step.tool !== "run_sim" && step.tool !== "vivado_build") return undefined;
	if (step.inputs) return step.inputs;
	const names = [...step.call.matchAll(/^\s*(?:files|sources|xdc)\s*[:=]\s*(.+)$/gim)].flatMap((m) => [...m[1]!.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((t) => t[1] ?? t[2] ?? t[3] ?? ""));
	if (names.length === 0 && step.tool !== "vivado_build") names.push(...step.target.split(/\s+/));
	return names.filter(Boolean);
}

/** Stage of a vivado_build step: the call's stage argument, else the result text. */
function vivadoBuildStage(call: string, result: string): "synth" | "impl" | "bitstream" {
	const arg = /^\s*stage\s*[:=]\s*(\w+)/im.exec(call)?.[1]?.toLowerCase() ?? /vivado_build\s+(synth|impl|bitstream)\b/i.exec(result)?.[1]?.toLowerCase();
	if (arg === "bitstream" || arg === "impl" || arg === "synth") return arg;
	if (/bitstream/i.test(result)) return "bitstream";
	if (/implementation|\bimpl\b|place|route/i.test(result)) return "impl";
	return "synth";
}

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
		if (!EDIT_TOOLS.has(step.tool)) continue;
		const proposal = proposalsById.get(step.id);
		if (proposal && proposal.state !== "accepted") continue;
		// The session records whether the file really changed. A failed call with an accepted proposal may have written before it failed, so unless recorded otherwise it counts. An unchanged file never does.
		if (proposal?.changed === false) continue;
		if (step.status !== "ok" && !(step.status === "error" && proposal)) continue;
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
		// A report reads an existing run; it never checks the edit.
		const isCheck = step.tool !== "vivado_report" && (CHECK_TOOLS.has(step.tool) || input.checkTools?.has(step.tool)
			|| (step.tool === "run_shell" && CHECK_SHELL_CALL_RE.test(step.call))
			// RV6: a safe Tcl run checks the plain-Tcl part; "not checkable here" (Vivado commands) or unavailable is no check.
			|| (step.tool === "tcl_check" && tclCheckRan(step.result)));
		if (!isCheck || step.status === "running" || step.status === "waiting") continue;
		// run_sim says what it established; only a checked pass is a pass. Older records fall back to the runner's wording.
		const simOutcome = step.tool === "run_sim" ? step.simOutcome ?? simOutcomeFromText(step.result, step.status === "ok") : undefined;
		const job = step.buildEvidence;
		const legacyBackground = step.tool === "vivado_job" || (step.tool === "vivado_build" && (/Started background job/.test(step.result) || /^\s*background\s*[:=]\s*(true|yes|1)/im.test(step.call)));
		const incomplete = job ? ["pending", "incomplete", "stale"].includes(job.status) : legacyBackground;
		const passed = job ? job.status === "passed" : legacyBackground ? false : simOutcome ? simOutcome.status === "passed" && step.status === "ok" : step.status === "ok";
		const error = passed ? undefined : firstErrorLine(step.result);
		const stale = lastEditIndex > i || job?.status === "stale";
		const call = step.call.trim();
		let build: Pick<ToolCheckInput, "kind" | "satisfies"> = {};
		if (step.tool === "vivado_build" || step.tool === "vivado_job") {
			let stage = job?.stage ?? vivadoBuildStage(step.call, step.result);
			// A build without an xdc: argument did not read the edited constraints, so it cannot cover them.
			const constraintEdit = [...fileMap.keys()].some((f) => /\.(?:xdc|sdc)$/i.test(f));
			if (!job && constraintEdit && stage !== "synth" && !/^\s*xdc\s*[:=]\s*\S/im.test(step.call)) stage = "synth";
			build = stage === "synth" ? { kind: "synthesis" } : stage === "impl" ? { kind: "implementation" } : { kind: "implementation", satisfies: ["timing"] };
		}
		const inputs = job?.inputs ?? checkInputs(step);
		evidenceInputs.push({ tool: step.tool, target: step.target, passed, ...build, ...(job ? { buildEvidence: job } : {}), ...(incomplete ? { incomplete: true } : {}), ...(simOutcome ? { simOutcome } : {}), ...(inputs ? { inputs } : {}), ...(error ? { error } : {}), ...(stale ? { ranBeforeLastEdit: true } : {}), output: step.result, ...(call ? { command: call } : {}) });
		checks.push({
			tool: step.tool,
			target: step.target,
			passed,
			...(incomplete || isInconclusiveSim(simOutcome) ? { incomplete: true } : {}),
			...(error ? { error } : {}),
			...(stale ? { ranBeforeLastEdit: true, editedAfter: lastEditPath } : {}),
		});
	}

	// No card for a turn that only wrote pages or notes (an index.html from a plain chat): nothing ran, nothing is required.
	const required = input.requiredChecks ?? defaultRequiredChecks([...fileMap.keys()]);
	const needsVerification = checks.length > 0 || (fileMap.size > 0 && (required.length > 0 || [...fileMap.keys()].some((file) => SOURCE_FILE_RE.test(file))));
	let evidence = needsVerification ? buildToolVerification(fileMap.size > 0, evidenceInputs, required, { changedFiles: [...fileMap.keys()], ...(input.checkpoint ? { checkpoint: input.checkpoint } : {}) }) : undefined;
	if (evidence && input.open?.length) evidence = { ...evidence, completion: "unverified", unverified: [...evidence.unverified, ...input.open] };
	const verdict = evidence ? turnVerdict(evidence, { hasEdits: fileMap.size > 0 }) : undefined;
	if (verdict?.state === "stale" && lastEditPath) verdict.staleAfter = lastEditPath;
	const out: WalkthroughEvent = {
		type: "walkthrough",
		id: input.id,
		files: [...fileMap.values()],
		checks,
		verification: verdict?.state ?? "not-applicable",
		...(verdict ? { verdict } : {}),
		...(evidence ? { evidence } : {}),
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
