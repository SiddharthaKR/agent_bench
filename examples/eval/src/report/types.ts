export type SuiteName = "verilog-eval" | "rtllm" | "project" | "cvdp";
export type ModeName = "raw" | "harness" | "cheap";
export type LevelName = "dev" | "held-out" | "n/a" | string;

export type FailureType = "compile" | "mismatch" | "timeout" | "no-answer" | "limit" | "other";

export type FailureCategory =
	| "width truncation"
	| "missing default in a case"
	| "latch inferred"
	| "blocking vs non-blocking in a clocked block"
	| "reset polarity"
	| "wrong port name"
	| "undeclared signal"
	| "syntax"
	| "off-by-one in a counter compare"
	| "timeout"
	| "other";

export interface TraceStep {
	tool: string;
	target: string;
	ok: boolean;
	summary: string;
}

export interface TraceSummary {
	server?: string;
	model?: string;
	modelCalls?: number;
	toolCalls?: number;
	tokensIn?: number;
	tokensOut?: number;
	elapsedMs?: number;
	reason?: string;
	fixedByLoop: boolean;
	firstCheckOk?: boolean;
	repairRounds: number;
	ttftS?: number;
	genTokPerSec?: number;
	runaway?: boolean;
	finishedServer?: string;
	finishedModel?: string;
	steps: TraceStep[];
}

export interface TaskRecord {
	suite: SuiteName;
	task: string;
	level: LevelName;
	server: string;
	model: string;
	finishedServer?: string;
	finishedModel?: string;
	mode: ModeName;
	attempt: number;
	pass: boolean;
	verdict: string;
	failureType?: FailureType;
	failureCategory?: FailureCategory;
	firstError?: string;
	errorFile?: string;
	errorLine?: number;
	errorHint?: string;
	mismatchDetail?: string;
	mismatchSignal?: string;
	answerCode?: string;
	judgeLog?: string;
	seconds: number;
	modelCalls?: number;
	toolCalls?: number;
	tokensIn?: number;
	tokensOut?: number;
	tokensPerSec?: number;
	ttftS?: number;
	genTokPerSec?: number;
	firstTryPass: boolean;
	runaway?: boolean;
	repairRounds: number;
	fixedByLoop: boolean;
	tracePath?: string;
	traceSteps: TraceStep[];
	when: string;
}

export interface FailureBreakdown {
	compile: number;
	mismatch: number;
	timeout: number;
	noAnswer: number;
	limit: number;
	other: number;
}

export interface SummaryRow {
	suite: SuiteName;
	server: string;
	model: string;
	finishedServer?: string;
	finishedModel?: string;
	mode: ModeName;
	runs: number;
	passed: number;
	total: number;
	passPct: number;
	passAt1Pct: number;
	firstTryPassed: number;
	firstTryPct: number;
	failures: FailureBreakdown;
	meanSeconds: number;
	medianSeconds: number;
	p95Seconds: number;
	meanModelCalls?: number;
	meanToolCalls?: number;
	meanTokensIn?: number;
	meanTokensOut?: number;
	meanTokensPerSec?: number;
	medianTtftS?: number;
	medianGenTokPerSec?: number;
	tokPerPass?: number;
	meanTokPerPassAttempt?: number;
	runaways?: number;
	flipCount: number;
	flippedTasks: string[];
	fixedByLoopCount?: number;
	fixedByLoopPct?: number;
}

export interface DeltaRow {
	suite: SuiteName;
	server: string;
	rawPassed: number;
	rawTotal: number;
	harnessPassed: number;
	harnessTotal: number;
	passDelta: number;
	firstTryDelta: number;
	timeRatio?: number;
	tokPerPassRatio?: number;
}

export interface PairedComparisonRow {
	suite: SuiteName;
	level: LevelName;
	server: string;
	model: string;
	bothPassed: number;
	bothFailed: number;
	wins: number;
	losses: number;
	pairedTotal: number;
	netDelta: number;
	unmatchedBaseline: number;
	unmatchedCandidate: number;
	skipped: number;
	winTasks?: string[];
	lossTasks?: string[];
	unmatchedTasks?: string[];
	skippedTasks?: string[];
}

export interface CategorySummaryRow {
	suite: SuiteName;
	mode: ModeName;
	counts: { category: FailureCategory; count: number }[];
	totalFailures: number;
}

export interface ReportData {
	generatedAt: string;
	records: TaskRecord[];
	summary: SummaryRow[];
	deltas: DeltaRow[];
	paired: PairedComparisonRow[];
	topCategories: CategorySummaryRow[];
}

export interface LoadRunsOptions {
	root?: string;
	suites?: SuiteName[];
	servers?: string[];
	modes?: ModeName[];
	runs?: string[];
	since?: string;
}

export interface RenderOptions {
	noHeldoutDetails?: boolean;
	maxFailureCards?: number;
}
