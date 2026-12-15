export interface BuildPort { name: string; direction: "input" | "output"; width: number; pins: string[]; ioStandard: string }
export interface BuildClock { name: string; ports: string[]; periodNs: number }
export type Resource = "lut" | "ff" | "bram" | "dsp";
/** Frozen as checks/build.json. Derived by the harness from approved facts, the requirements and the plan. */
export interface BuildSpec {
	schema: 1; top: string; part: string; sources: string[]; xdc: string; tcl: string; buildDir: string;
	clocks: BuildClock[]; ports: BuildPort[]; allowedPins: string[];
	declaredExceptions: { command: string; reason: string }[];
	/** Top ports the specification gives no I/O timing for; check_timing may list them as having no delay. */
	ioUntimed: string[];
	resourceLimits: Partial<Record<Resource, number>>;
	budget: Partial<Record<Resource, number>>;
	maxThreads: number; timeoutSec: number;
}
export interface ConstraintVerdict { ok: boolean; problems: string[]; notes: string[] }
export interface GateVerdict { ok: boolean; problems: string[]; /** Subset of problems where evidence is missing or unreadable rather than a check failing. */ unverified?: string[]; notes: string[]; details: Record<string, unknown> }
export interface XdcStatement { line: number; text: string; words: string[] }
export function parseXdc(text: string): XdcStatement[];
export function checkConstraints(xdc: string, spec: BuildSpec): ConstraintVerdict;

export interface BuildSummary {
	schema: 1; id: string; startedMs: number; finishedMs: number; elapsedSec: number; exitCode: number | null; timedOut: boolean;
	inputsHash: string; outDir: string; bit: string; vivado: string; error?: string;
}
export interface FileInfo { exists: boolean; size?: number; mtimeMs?: number; sha256?: string; /** First bytes of the file as latin1: the .bit header names the design and the device. */ header?: string }
export interface GateContext {
	spec: BuildSpec;
	/** Absent when no build ran for these inputs. */
	summary?: BuildSummary;
	/** Report texts by file name; a missing file is absent, never an empty string. */
	reports: Record<string, string | undefined>;
	/** Contents of the XDC the build read. */
	xdc?: string;
	/** The artifact on disk. */
	bit?: FileInfo;
	/** Inputs hash recomputed from the workspace now. */
	currentInputsHash: string;
	/** Hashes of artifacts that predate this build and must not be accepted. */
	knownOldHashes?: string[];
}
export function parseAbLog(log: string): { stages: Record<string, "begin" | "ok" | "failed">; errors: string[]; part?: string; result: Record<string, number>; flow?: "ok" | "failed" };
export function parseRouteStatus(text: string): { unrouted: number | undefined; routingErrors: number | undefined; fullyRouted: boolean };
export function parseDrc(text: string): { errors: { id: string; message: string }[]; criticalWarnings: { id: string; message: string }[]; warnings: number; unverified?: string };
export function drcUnverified(text: string): string | undefined;
export function parseCheckTiming(text: string): { counts: Record<string, number>; ports: Record<string, string[]> };
export function parseTimingSummary(text: string): { wns?: number; tns?: number; whs?: number; ths?: number; wpws?: number; allMet?: boolean; clocks: { name: string; periodNs: number }[] };
export function parseUtilization(text: string): Partial<Record<Resource, number>>;
export function artifactFresh(file: FileInfo, build: { exitCode: number | null; inputsHash: string; startedMs: number }, currentInputsHash: string, knownOldHashes?: string[]): { fresh: boolean; reasons: string[] };
export function inputsHash(files: { path: string; content: string | Uint8Array }[]): string;
export function evaluateGate(gate: "synth" | "impl" | "timing" | "bitstream", ctx: GateContext): GateVerdict;
export const GATES: string[];
export function currentInputs(spec: BuildSpec, cwd?: string): string;
export function collectContext(spec: BuildSpec, cwd?: string): GateContext;
export function runBuild(spec: BuildSpec, cwd?: string, exec?: unknown): BuildSummary;
export function loadLatest(spec: BuildSpec, cwd?: string): { summary: BuildSummary; dir: string } | undefined;
