import type { VerificationResource } from "../shared/api.ts";

/** Per-project timing goals from the "timingGoals" object of project.json. */
export interface TimingGoals {
	top: string;
	part: string;
	/** HDL files, relative to the project folder. */
	files: string[];
	/** Constraints file, relative to the project folder. */
	xdc?: string;
	/** Testbench files for the Icarus functional regression (top module `tb`). */
	testbench: string[];
	/** Target clocks; the tightest period is the one the loop enforces. */
	clocks: { name: string; periodNs: number }[];
	latency: { min: number; max: number };
	allowLatencyChange: boolean;
	resources: Partial<Record<VerificationResource, { min?: number; max?: number }>>;
	/** Implementation repeats with different placer directives; 1 = single run. */
	implRuns: number;
	timeoutSec: number;
}

const RESOURCES: VerificationResource[] = ["lut", "ff", "bram", "uram", "dsp"];
const SAFE_PATH = (v: unknown): v is string => typeof v === "string" && v.length > 0 && !v.startsWith("/") && !/^[a-zA-Z]:/.test(v) && v.split(/[\/]/).every((p) => p !== ".." && p !== "");

export function parseTimingGoals(raw: unknown): { ok: true; goals: TimingGoals } | { ok: false; error: string } {
	const bad = (message: string) => ({ ok: false as const, error: `project.json: timingGoals ${message}` });
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return bad("must be an object.");
	const o = raw as Record<string, unknown>;
	if (typeof o.top !== "string" || !/^\w+$/.test(o.top)) return bad("needs a \"top\" module name.");
	if (typeof o.part !== "string" || !/^[\w-]+$/.test(o.part)) return bad("needs a \"part\".");
	if (!Array.isArray(o.files) || !o.files.length || !o.files.every(SAFE_PATH)) return bad("needs a non-empty \"files\" list of relative paths.");
	if (o.xdc !== undefined && !SAFE_PATH(o.xdc)) return bad("\"xdc\" must be a relative path.");
	const testbench = o.testbench ?? [];
	if (!Array.isArray(testbench) || !testbench.every(SAFE_PATH)) return bad("\"testbench\" must be a list of relative paths.");
	if (!Array.isArray(o.clocks) || !o.clocks.length) return bad("needs at least one clock.");
	const clocks: TimingGoals["clocks"] = [];
	for (const c of o.clocks as Record<string, unknown>[]) {
		if (!c || typeof c.name !== "string" || !/^\w+$/.test(c.name) || typeof c.periodNs !== "number" || !(c.periodNs > 0)) return bad("clocks need a \"name\" and a positive \"periodNs\".");
		clocks.push({ name: c.name, periodNs: c.periodNs });
	}
	const lat = o.latency as Record<string, unknown> | undefined;
	if (!lat || !Number.isInteger(lat.min) || !Number.isInteger(lat.max) || (lat.min as number) < 0 || (lat.min as number) > (lat.max as number)) return bad("needs \"latency\" {min, max} in cycles.");
	const resources: TimingGoals["resources"] = {};
	for (const [key, range] of Object.entries((o.resources ?? {}) as Record<string, unknown>)) {
		const r = range as Record<string, unknown>;
		if (!RESOURCES.includes(key as VerificationResource) || !r || typeof r !== "object" ||
			[r.min, r.max].some((v) => v !== undefined && (typeof v !== "number" || v < 0))) return bad(`has an invalid resource ceiling "${key}".`);
		resources[key as VerificationResource] = { ...(r.min !== undefined ? { min: r.min as number } : {}), ...(r.max !== undefined ? { max: r.max as number } : {}) };
	}
	const implRuns = o.implRuns ?? 1;
	if (!Number.isInteger(implRuns) || (implRuns as number) < 1 || (implRuns as number) > 5) return bad("\"implRuns\" must be an integer from 1 to 5.");
	const timeoutSec = o.timeoutSec ?? 1800;
	if (typeof timeoutSec !== "number" || !(timeoutSec > 0)) return bad("\"timeoutSec\" must be positive.");
	return { ok: true, goals: {
		top: o.top, part: o.part, files: o.files as string[], ...(o.xdc ? { xdc: o.xdc as string } : {}), testbench: testbench as string[], clocks,
		latency: { min: lat.min as number, max: lat.max as number }, allowLatencyChange: o.allowLatencyChange === true, resources,
		implRuns: implRuns as number, timeoutSec,
	} };
}
