/**
 * Types shared by the engine, the local server and the browser app.
 * Types only: nothing here may import Node or browser code.
 */
import type { NetResult } from "./net.ts";

// ---------- Files ----------

export interface TreeNode {
	name: string;
	/** Path from the project folder, forward slashes. */
	path: string;
	/** Present for folders, sorted folders first then by name. */
	children?: TreeNode[];
}

export interface DiffLine {
	kind: "same" | "add" | "del";
	text: string;
	/** Line number in the old file (same, del) or the new file (add). */
	line: number;
}

// ---------- App configuration ----------

export interface QualityCommands {
	lint?: string[];
	synth?: string[];
}

export interface AgentInfo {
	/** Folder name under agents/. */
	id: string;
	name: string;
	tools: string[];
}

export interface ServerInfo {
	/** Key in config.json. */
	id: string;
	baseUrl: string;
	model: string;
	draftModel?: string;
	isLmStudio?: boolean;
	/** The settings from config.json the top bar's model info shows. Absent means the server's own default. */
	temperature?: number;
	maxTokens?: number;
	contextTokens?: number;
	reasoningEffort?: string;
	seconds?: number;
}

export interface AppConfig {
	agents: AgentInfo[];
	servers: ServerInfo[];
	/** Optional server id used for AI workflow drafts. */
	draftServer?: string;
	/** Folder the app was started in; the default project folder. */
	defaultFolder: string;
	/** False when AGENT_BENCH_GUIDES=off: hide the first-use tour and the Workflow tutorial. */
	guides?: boolean;
}

// ---------- Work screen: one chat session with one agent ----------

export type StepStatus = "running" | "ok" | "error" | "waiting" | "rejected" | "blocked";

/**
 * Everything the Work screen shows arrives as these events, in order.
 * Events with the same `type` and `id` update the earlier one (a step starts
 * as "running" and is sent again when it ends). A proposal has the same id as
 * the step it belongs to.
 */
export interface UserQuestion {
	pending?: boolean;
	id: string;
	question: string;
	assumption?: string;
	kind?: "question" | "cloud_preview";
	previewText?: string;
	provider?: string;
	answer: string | null;
}

type SessionEventBody =
	| ({ type: "question" } & UserQuestion)
	/** The agent started or stopped working, or waits for the user to accept a change. */
	| { type: "status"; state: "idle" | "working" | "waiting" }
	| { type: "user"; id: string; text: string; /** Accepted but cancelled before dispatch; retained only as visible history. */ cancelled?: boolean }
	/** Live text while the model is writing its reply. `kind` thinking = its reasoning. */
	| { type: "stream"; kind: "thinking" | "text"; delta: string }
	/** One tool call. */
	| {
			type: "step";
			id: string;
			tool: string;
			/** Short subject, usually the file path. */
			target: string;
			status: StepStatus;
			/** What the model wrote before the call (its reasoning and notes). */
			thinking: string;
			/** The call as the model wrote it. */
			call: string;
			/** What the tool answered. Empty while running. */
			result: string;
			ms?: number;
			netResult?: NetResult;
			/** Files the check really used, recorded at execution; absent for old sessions and tools that do not record them. */
			inputs?: string[];
			/** REL3-A6/J3: for a successful read_file, the read file's sha256 from the bytes it showed. Absent for old sessions. */
			revision?: { path: string; sha256: string };
			/** What a simulation really established, from the runner. Absent for other tools and old sessions. */
			simOutcome?: SimOutcome;
			buildEvidence?: BuildEvidence;
			plotData?: CsvPlotData;
			workflowDraft?: DraftWorkflowSuccess;
	  }
	/** An edit that waits for the user. Answer with POST .../resolve. */
	| {
		type: "proposal"; id: string; path: string; isNew: boolean; diff: DiffLine[]; state: "pending" | "accepted" | "rejected";
		/** Set after the call ran: whether the file contents really changed. Missing in older sessions. */
		changed?: boolean;
		/** "command" is a tool run (shell, host, remote, agent) approved in the chat; a missing kind means "edit", a file change shown in its own editor tab. */
		kind?: "edit" | "command";
		/** For a command: a short label ("Run command", "Ask agent x", "Run on host") and the text being approved. */
		label?: string;
		command?: string;
	}
	/** The agent's message to the user. */
	| { type: "agent"; id: string; text: string; /** What the model thought before this answer, if it said. */ thinking?: string }
	/** A line from the app itself: stopped, error, loop guard. */
	| { type: "note"; id: string; text: string; tone: "info" | "bad"; details?: string }
	/** A file in the project changed (by the agent). */
	| { type: "file"; path: string }
	| { type: "speculative"; active: boolean; draftModel?: string; statusLine?: string }
	/** One turn's summary: files, checks and the verdict. */
	| import("../walkthrough.ts").WalkthroughEvent
	| { type: "usage"; modelCalls: number; contextTokens: number; outputTokens: number; server?: string; model?: string; /** The context budget the session trims to. */ contextLimit?: number; /** Sampling temperature sent; absent means the server's default. */ temperature?: number };

/** Execution owner for history/evidence; absent on global status/usage/streams and in legacy snapshots. */
export type SessionEvent = SessionEventBody & { turn?: number };

export const REASONING_EFFORTS = ["low", "medium", "high", "xhigh"] as const;
export type ReasoningEffort = (typeof REASONING_EFFORTS)[number];

export interface CreateSessionRequest {
	/** Per-session reasoning effort; absent keeps the server's extra.reasoning_effort. */
	effort?: ReasoningEffort;
	/** Opt-in prose preference; code, identifiers and tool protocols remain unchanged. */
	responseLanguage?: "ja";
	/** REL3-F: FPGA Factory in Work. The agent stays the real agent id; this flag routes tasks through automatic factory preparation. */
	factory?: boolean;
	protect?: string[];
	agent: string;
	folder: string;
	server: string;
	model?: string;
	askFirst: boolean;
	yolo?: boolean;
	branch?: boolean;
	loadNotes?: boolean;
	projectContext?: boolean;
	verifyAfterEdit?: boolean;
	/** RV6: offer tcl_check (Settings → Safe Tcl check). */
	tclCheck?: boolean;
	notesLimit?: number;
	ipPins?: boolean;
	compileAfterEdit?: boolean;
	speculativeDecoding?: boolean;
	vivadoLogDigest?: boolean;
	errorLibraryHints?: boolean;
	collectErrorCandidates?: boolean;
	askRemote?: boolean;
	escalate?: boolean;
	continueFrom?: string;
}

export interface CreateSessionResponse {
	id: string;
}

// ---------- Workflows ----------

/** Where to go when a step fails, and how many rounds the whole run may take. */
export interface OnFail {
	/** Fallback step when the diagnostic cannot identify one output owner. */
	goTo: string;
	maxRounds: number;
	/** On a command failure, prefer the earlier agent that owns the reported file. */
	routeByOutput?: boolean;
	/** On a command failure whose output contains `output` verbatim, go back to `goTo` instead (first match wins). */
	routes?: { output: string; goTo: string }[];
}

/** Structured result of one simulation run. Only "passed" with checks above zero proves functional success. */
export interface SimOutcome {
	status: "passed" | "failed" | "compile-error" | "timeout" | "unavailable" | "incomplete";
	/** Real PASS or assertion lines counted; a summary line is not one. */
	checks?: number;
	/** When the simulator started (ms since epoch): a waveform older than this is not this run's evidence. */
	startedAt?: number;
}

export type ArtifactKind = "hdl_source" | "hdl_testbench" | "sim_log" | "report" | "csv" | "binary" | "file";

export interface ArtifactPort {
	name: string;
	kind: ArtifactKind;
	path?: string;
	pattern?: string;
	required?: boolean;
	/** Explicit staging destination inside the workspace before this step runs. */
	stageAs?: string;
	/** Optional expected HDL module name and port names for interface contract checks. */
	expectedModule?: string;
	expectedPorts?: string[];
}

interface StepBase {
	id: string;
	name: string;
	enabled?: boolean;
	onFail?: OnFail;
	/** Stop after this step until the user continues. */
	pause?: boolean;
	/** Run only in the first round; later rounds keep the result. */
	once?: boolean;
	/** Run only when a later check failed and sent the run back here; skipped otherwise. */
	afterFailure?: boolean;
	/**
	 * Evidence an earlier step of this run selected: its passing output has a line starting with `line` that names
	 * `(record sha256 <digest>)` of `file`. Before this step runs, the file must match that digest, or be absent when no
	 * such line was printed; otherwise the run stops here. With `skip`, matching evidence skips the step; `text` says why.
	 */
	evidence?: { step: string; line: string; file: string; text: string; skip?: boolean };
	/** Consecutive steps with the same group run at the same time. */
	parallel?: string;
	/** Explicit predecessor step IDs for partial joins; when set, runs as soon as dependencies finish. */
	dependsOn?: string[];
	/** Conditional execution relative to dependsOn outcomes (default: "on_pass"). */
	condition?: "always" | "on_pass" | "on_fail";
	/** Typed artifact ports consumed and produced by this step. */
	inputs?: ArtifactPort[];
	outputs?: ArtifactPort[];
	/** True when this step is an explicit interface adapter between incompatible ports. */
	adapter?: boolean;
	/** Optional list of check step IDs that must all pass to satisfy a multi-check goal. */
	goalChecks?: string[];
}

/** The model works on a task with a fresh context. */
export interface AgentStep extends StepBase {
	takeover?: "default";
	/**
	 * Earlier checks of this run whose passing output records the validated first failure on the unmodified design, as a
	 * `first failure (<bench>): <line>` line. The first attempt receives it as the problem to repair; retries keep it as
	 * the original symptom, apart from the latest failure.
	 */
	failureFrom?: string[];
	/** Files protected for this step only. May contain workflow placeholders. */
	protect?: string[];
	/** Skills preloaded into this step's system prompt. */
	skills?: string[];
	/** Suppress named skills even when enabled by the agent profile. */
	excludedSkills?: string[];
	/** Omit these attached MCP servers for this step. */
	excludedMcpServers?: string[];
	/** A fixed reference supplied to this step for a controlled comparison. */
	referenceContext?: { kind: "rag" | "memory"; source: string; text: string };
	type: "agent";
	/** Folder name under agents/. */
	agent: string;
	/** May contain {task} and {name} placeholders for workflow variables. */
	task: string;
	/** Settings for this step only. Each one falls back to the agent's or the server's own value. */
	server?: string;
	model?: string;
	temperature?: number;
	/** Most tool calls this step may make. */
	maxTurns?: number;
	/** Time limit for this step, in seconds. */
	maxSeconds?: number;
	/** Try the cheap one-pass worker before the supervised factory ladder. */
	cheapFirst?: boolean;
	/** Extra request fields for this step, merged over the server's own `extra`. */
	extra?: Record<string, unknown>;
	/** Settings used instead when this step runs again after a failed check. */
	retry?: { task?: string; skills?: string[]; protect?: string[]; server?: string; model?: string; temperature?: number; maxTurns?: number; maxSeconds?: number; extra?: Record<string, unknown>; editPolicy?: AgentStep["editPolicy"] };
	/** Tool names this step may use; a subset of the agent's tools. */
	tools?: string[];
	/** How the step edits existing files: "rewrite" (default) or "minimal" (smallest change with replace_lines). */
	editPolicy?: "rewrite" | "minimal";
	/** Ordered list of fallback servers to escalate to after 2 failed checks. */
	escalate?: string[];
	ipPins?: boolean;
	compileAfterEdit?: boolean;
	/** Optional read-only knowledge lookup policy (default: off). */
	research?: AgentResearchConfig;
}

/** A program runs; no model. Passes on exit code 0 with no failure line in its output. */
export interface CommandStep extends StepBase {
	type: "command";
	/** Program and arguments. May contain {name} placeholders. Runs in the project folder. */
	command?: string[];
	/** Name of a command in project.json ("commands.<name>"). Used instead of `command`. */
	projectCommand?: string;
	/** The command is a reproducer: a normal semantic failure passes, while an unexpected success fails. Infrastructure failures never pass. */
	expectFailure?: boolean;
	timeoutSec?: number;
	/** VCD path to inspect after an assertion failure (opt-in). */
	vcd?: string;
}

export type CsvPlotType = "line" | "step" | "scatter";

export interface CsvPlotPoint {
	x: number;
	y: number;
}

export interface CsvPlotSeries {
	name: string;
	points: CsvPlotPoint[];
	isGolden?: boolean;
	qFormat?: string;
}

export interface CsvPlotData {
	title: string;
	plotType: CsvPlotType;
	xLabel: string;
	yLabel: string;
	grid: boolean;
	yMin?: number;
	yMax?: number;
	rowCount: number;
	series: CsvPlotSeries[];
}

/** A workflow step that plots a project CSV file. */
export interface CsvPlotStep extends StepBase {
	type: "csv_plot";
	path: string;
	plotType?: CsvPlotType;
	columns: string[];
	xColumn?: string;
	golden?: string;
	keyColumn?: string;
	qFormats?: Record<string, string>;
	yMin?: number;
	yMax?: number;
	grid?: boolean;
}

export type ResearchPolicy = "off" | "when_needed";
export type ResearchStatus = "found" | "empty" | "unavailable" | "skipped";

export interface ResearchEvidencePacket {
	status: ResearchStatus;
	reason: string;
	sourcesSearched: string[];
	findings: string[];
	references: string[];
	unresolved: string[];
}

export interface AgentResearchConfig {
	policy: ResearchPolicy;
	tools?: string[];
	query?: string;
}

/** A read-only research node that gathers evidence without modifying project files. */
export interface ResearchStep extends StepBase {
	type: "research";
	query: string;
	tools?: string[];
	server?: string;
	model?: string;
	maxSeconds?: number;
}
/** A step handled by an optional plug-in (for example "judge" or "raw" in the eval example). */
export interface SpecialStep extends StepBase {
	type: "judge" | "raw";
	file?: string;
	server?: string;
	model?: string;
	maxSeconds?: number;
}

export type WorkflowStep = AgentStep | CommandStep | CsvPlotStep | ResearchStep | SpecialStep;

export type WorkflowGroup = "yours" | "starters" | "examples" | "evaluation";

/** A project value read from a file, e.g. an FPGA part number. */
export interface FactoryFact { id: string; source: string; pattern: string }

export interface WorkflowFactory {
	version: 1;
	goal: string;
	mode?: "checkpointed" | "yolo";
	/** false turns error-library hints off for this workflow; unset keeps the factory default (on). */
	errorHints?: boolean;
	/** Replaces the server profile's time scale for factory runs. */
	timeScale?: number;
	/** false publishes no snapshot after verification, as for a verification-only task. */
	promote?: boolean;
	/** false disables model thinking for factory runs; unset follows the server profile. */
	think?: boolean;
	/** Project facts added to project.json `facts`; an entry here wins on id. */
	facts?: FactoryFact[];
}

export interface Workflow {
	/** Experimental: lead retry evidence with the printed expected/got rows and drop testbench source for aggregate \$fatal lines. Off by default (E4.1 missed its keep rule). */
	retryEvidence?: "rows-first";
	factory?: WorkflowFactory;
	protect?: string[];
	id: string;
	name: string;
	description?: string;
	/** Set on a user copy created from an opt-in workflow starter. */
	starterId?: string;
	/** Set by the loader from where the workflow was read; not saved to disk. */
	group?: WorkflowGroup;
	/** Default task text shown in the run box. */
	task: string;
	/** Values for {name} placeholders, e.g. file paths. */
	vars: Record<string, string>;
	steps: WorkflowStep[];
}

export interface WorkflowStarter {
	id: string;
	name: string;
	description: string;
	workflow: Workflow;
}

export type RunStatus = "idle" | "running" | "waiting" | "paused" | "done" | "failed" | "stopped";
export type StepRunStatus = "waiting" | "running" | "passed" | "failed" | "kept" | "skipped";

export interface AgentContextEvidence {
	traceDir: string;
	skills: { name: string; status: "offered" | "preloaded" | "loaded" }[];
	mcp?: { name: string; status: "unavailable" | "connected" | "used" }[];
	reference?: { kind: "rag" | "memory"; source: string };
	limit?: "time" | "turns";
}

export interface StepRun {
	stepId: string;
	status: StepRunStatus;
	/** Round in which this result was produced. */
	round: number;
	/** Short result: the agent's last message, or the end of the command output. */
	text: string;
	ms: number;
	server?: string;
	model?: string;
	plotData?: CsvPlotData;
	research?: ResearchEvidencePacket;
	agentContext?: AgentContextEvidence;
	failureEvidence?: WorkflowFailureEvidence;
	repairEdits?: WorkflowRepairEdit[];
}

export interface WorkflowFailureEvidence {
	message: string;
	/** What kind of failure this was: tool-protocol, checker, compiler, elaboration, behavior, timeout, infrastructure or unknown. */
	kind?: string;
	source?: { path: string; line: number; startLine: number; lines: string[] };
	/** A built-in compile rule for the reported message and source line, shown after the nearby code. */
	hint?: string;
}

export interface WorkflowRepairEdit {
	path: string;
	lines: DiffLine[];
	previewLimited?: boolean;
}

export type VerificationKind = "compile" | "lint" | "simulation" | "synthesis" | "implementation" | "timing" | "command";
export type VerificationStatus = "pass" | "fail" | "not_run" | "running";
export interface BuildEvidence {
	jobId: string;
	attempt: number;
	top: string;
	part: string;
	stage: string;
	status: "pending" | "incomplete" | "failed" | "passed" | "stale";
	inputs: string[];
	inputHashes: Record<string, string>;
	reasons: string[];
}

export interface VivadoJobRecord {
	id: string; top: string; part?: string; attempt: number;
	target: string; stage: string;
	state: "queued" | "running" | "succeeded" | "failed" | "cancelled" | "interrupted";
	pid: number | null; startedAt: string; endedAt: string | null;
	dir: string; summary?: string; inputHashes?: Record<string, string>;
}

export interface VerificationCheck {
	buildEvidence?: BuildEvidence;
	stepId: string;
	name: string;
	kind: VerificationKind;
	status: VerificationStatus;
	command: string;
	expectation: "success" | "failure";
	ms: number;
	firstFailure?: string;
	/** Tool version as printed by the tool; absent when unknown. */
	toolVersion?: string;
	artifacts?: string[];
	/** Present only when a timing report was parsed. */
	timing?: { worstSlackNs: number; targetClockNs?: number };
	/** Present only when a utilization report was parsed. */
	resources?: Partial<Record<VerificationResource, number>>;
	/** Present only for Vitis HLS csynth checks. */
	hls?: { ii?: number; latencyCycles?: number; diagnostics?: string[] };
	/** Other required kinds this passing check also satisfies (a simulation compiles first; a bitstream build implements and times). */
	satisfies?: VerificationKind[];
	/** Ran before the last edit, so it cannot satisfy a gate. */
	stale?: boolean;
	/** Normalized project-relative files the check used. Absent means unknown (legacy); an empty list means none could be resolved. */
	inputs?: string[];
}
export type VerificationResource = "lut" | "ff" | "bram" | "uram" | "dsp";
export interface VerificationSummary {
	overall: "pass" | "fail" | "incomplete";
	checks: VerificationCheck[];
	unverified: string[];
	/** Candidate minus baseline; only for values present in both. */
	deltas?: Partial<Record<VerificationResource | "worstSlackNs" | "ii" | "latencyCycles", number>>;
	latency?: { declared?: number; observed?: number };
	changedFiles?: string[];
	checkpoint?: string;
	reproduction?: string;
	/** Set once a source edit is known; "verified" needs every required check to pass. */
	completion?: "verified" | "unverified";
	/** Required check kinds the gate used; lets the turn verdict be recomputed from the summary. */
	required?: VerificationKind[];
}

export type TurnVerdictState = "passed" | "incomplete" | "failed" | "stale" | "not-run" | "not-applicable";
/** The one verdict for a turn's edits: the walkthrough, the reminder and the web labels all derive from it. */
export interface TurnVerdict {
	state: TurnVerdictState;
	passed: VerificationKind[];
	remaining: VerificationKind[];
	/** Edited files a required check did not cover, per kind. */
	uncovered?: { kind: VerificationKind; files: string[]; reason?: string }[];
	/** The file edited after the last check (stale only). */
	staleAfter?: string;
}

export interface WorkflowRunState {
	factory?: import("./factory.ts").FactoryRunState;
	pendingQuestions?: (UserQuestion & { stepId: string })[];
	status: RunStatus;
	/** Set when the run ended at a gate that belongs to a later phase. The status stays "failed"; the run never counts as a pass. */
	blocked?: { stepId: string; phase: string; reason: string };
	/** 1-based step number when a partial run stops at `toStep`. */
	stoppedAtStep?: number;
	round: number;
	/** Id of the step that is running or comes next; null when finished. */
	current: string | null;
	steps: StepRun[];
	/** One line per loop back, pause, stop and finished round. */
	log: string[];
	/** Structured tool evidence derived from command steps; missing checks remain NOT RUN. */
	verification?: VerificationSummary;
	/** Error-hint funnel for this run, present only when hints were on: checks whose output the detectors could read, hints produced, hints given to a repair worker, and workers that then saved an edit. */
	hintFunnel?: { eligible: number; generated: number; /** Hints put into a repair worker's task text. Added with E3. */ attached?: number; /** Of those, hints whose request was sent to the model. Records written before E3 counted attachment here. */ delivered: number; relevantEdit: number };
	/** Latest round where all required check/goal steps passed, preserved if a later attempt fails. */
	verifiedCandidate?: { round: number; checkStepIds: string[] };
}

export type WorkflowEvent =
	| ({ type: "question"; stepId: string } & UserQuestion)
	/** The whole state, sent after every change. Simple and always consistent. */
	| { type: "state"; state: WorkflowRunState }
	/** A progress line from the step that is running (a tool call of an agent step). */
	| { type: "line"; stepId: string; text: string };

export interface RunWorkflowRequest {
	/** Skills added to every agent step, including retries. */
	skills?: string[];
	/** The workflow as currently edited in the browser. */
	workflow: Workflow;
	folder: string;
	server: string;
	model?: string;
	task: string;
	/** Optional first step (id or 1-based index). Steps before it are skipped. */
	fromStep?: string | number;
	/** Optional last step (id or 1-based index). Steps after it do not run. */
	toStep?: string | number;
	ipPins?: boolean;
	compileAfterEdit?: boolean;
	vivadoLogDigest?: boolean;
	errorLibraryHints?: boolean;
	collectErrorCandidates?: boolean;
	askRemote?: boolean;
	escalate?: boolean;
}

export interface RunWorkflowResponse {
	id: string;
}

export interface DraftNewCommand {
	name: string;
	command: string;
	description: string;
}

export interface DraftWorkflowRequest {
	goal: string;
	folder: string;
	server?: string;
	model?: string;
}

export interface WorkflowPlanMessage {
	role: "user" | "assistant";
	content: string;
}

export interface PlanWorkflowRequest extends Omit<DraftWorkflowRequest, "goal"> {
	messages: WorkflowPlanMessage[];
	context?: string;
}

export interface PlanWorkflowResponse {
	reply: string;
	server: string;
}

export interface DraftWorkflowSuccess {
	ok: true;
	workflow: Workflow;
	newCommands: DraftNewCommand[];
	server: string;
	notice?: string;
}

export interface DraftWorkflowFailure {
	ok: false;
	errors: string[];
	raw: string;
	server: string;
	notice?: string;
}

export type DraftWorkflowResponse = DraftWorkflowSuccess | DraftWorkflowFailure;
