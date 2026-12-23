import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { isFailureLine } from "./fpga/tool-output.ts";
import { LoopGuard, type FailureFingerprint } from "./guard.ts";
export { fingerprintKey, type FailureFingerprint } from "./guard.ts";
import { looksLikeTestbench } from "./tools/edit_policy.ts";
import { portMismatches } from "./tools/port_mismatch.ts";
import { otherErrors, unresolvedModules } from "./tools/edit_compile.ts";
import { waveformFailureContext } from "./wave/failure.ts";


const TIME = /\b(?:time|t)\s*[:=]?\s*(\d+(?:\.\d+)?(?:\s*(?:fs|ps|ns|us|ms|s))?)\b|\bat\s+(?:time\s+)?(\d+)\b|@\s*(\d+)/i;
const EXPECTED = /\b(?:expected|wanted|want|exp)\b\s*[:=]?\s*(\S+?)[,;)]?(?:\s|$)/i;
const OBSERVED = /\b(?:got|observed|actual|act|saw)\b\s*[:=]?\s*(\S+?)[,;)]?(?:\s|$)/i;

/** The first failing line of a run_sim result, reduced to check, first failing time, expected and observed values. */
export function fingerprintSimFailure(text: string, files: string[]): FailureFingerprint | undefined {
	const line = text.split(/\r?\n/).map((l) => l.trim()).find((l) => isFailureLine(l) && !/^simulation failed/i.test(l));
	if (!line) return undefined;
	const time = TIME.exec(line);
	const expected = EXPECTED.exec(line)?.[1];
	const observed = OBSERVED.exec(line)?.[1];
	const named = /^\W*(?:FAIL(?:ED)?|ERROR|ASSERT(?:ION)?(?: FAILED)?)\W+([A-Za-z_]\w*)\b/i.exec(line)?.[1];
	// Without a name, the line with paths, numbers and parenthesised locations removed stands in for the check.
	const check = named && !/^(?:time|at|expected|got|wanted|want|exp|act)$/i.test(named)
		? named
		: line.replace(/\([^)]*\)/g, "").replace(/[A-Za-z]:[\\/]\S+|\S+\.s?v:\d+\S*/g, "").replace(/\d+/g, "#").replace(/\s+/g, " ").trim();
	return { check, ...((time?.[1] ?? time?.[2] ?? time?.[3]) ? { time: (time![1] ?? time![2] ?? time![3])!.replace(/\s+/g, "") } : {}), ...(expected ? { expected } : {}), ...(observed ? { observed } : {}), files };
}


export type FailureKind = "rtl-defect" | "bench-defect" | "interface-mismatch" | "missing-files" | "unknown";

export interface ClassifyInput {
	status: "failed" | "compile-error";
	output: string;
	fingerprint?: FailureFingerprint;
	/** Files that are benches, as given to run_sim. */
	benchFiles: string[];
	/** Text of each bench, to find its own stated spec comments. */
	benchText: Record<string, string>;
	/** Result of running the bench against a known-good reference design, when one is given. */
	reference?: "passes" | "fails";
	protectedFiles?: string[];
	/** Files edited since the previous run, as context for an interface mismatch. */
	editedFiles?: string[];
	ja?: boolean;
}

export interface FailureVerdict { kind: FailureKind; evidence: string; advice: string }

const norm = (p: string) => p.replace(/\\/g, "/").replace(/^\.\//, "").toLowerCase();
const protectedPathMatches = (protectedPath: string, file: string) => {
	const protectedNorm = norm(protectedPath);
	const fileNorm = norm(file);
	return fileNorm === protectedNorm || (protectedNorm.endsWith("/") && fileNorm.startsWith(protectedNorm));
};

/** Decide from evidence only; with none the answer is unknown. */
export function classifyFailure(input: ClassifyInput): FailureVerdict {
	const benches = new Set(input.benchFiles.map(norm));
	const isProtected = input.benchFiles.some((f) => (input.protectedFiles ?? []).some((p) => protectedPathMatches(p, f)));
	const protectedAdvice = "The bench is protected: do not edit it. Report the conflict to the user and keep the design unchanged.";
	const benchAdvice = isProtected
		? protectedAdvice
		: "Do not edit the bench to match the design, and do not change expected values or delete checks. Report the conflict; a bench of your own may be repaired only against a known-good reference.";
	const rtlAdvice = "Make one bounded repair of the design, then rerun this check and the ones that passed before.";
	const bench = (evidence: string): FailureVerdict => ({ kind: "bench-defect", evidence, advice: benchAdvice });
	const rtl = (evidence: string): FailureVerdict => ({ kind: "rtl-defect", evidence, advice: rtlAdvice });

	if (input.status === "compile-error") {
		// IL3a: only modules the compiler could not find means files were left out, not that the design is wrong.
		const lines = input.output.split(/\r?\n/);
		if (unresolvedModules(lines).size > 0 && otherErrors(lines).length === 0) return {
			kind: "missing-files",
			evidence: input.ja ? "コンパイルの誤りは、見つからないモジュールだけです" : "the only compile errors are modules the compiler could not find",
			advice: input.ja ? "コンパイル結果が挙げたファイルを追加して再実行してください。このために設計を編集する必要はありません。" : "Add the files the compile result names and rerun; the design needs no edit for this.",
		};
		// A missing named port is reported at the instance; its cause may be an edit to the module header.
		const mismatches = portMismatches(input.output.split(/\r?\n/));
		if (mismatches.length) {
			const ports = [...new Set(mismatches.map((m) => m.port))].join(", ");
			const locked = mismatches.map((m) => m.file).filter((f) => (input.protectedFiles ?? []).some((p) => protectedPathMatches(p, f)) || (isProtected && benches.has(norm(f))));
			const edited = (input.editedFiles ?? []).filter((f) => !benches.has(norm(f)));
			return {
				kind: "interface-mismatch",
				evidence: `a compile error names a port the instantiated module does not declare: ${mismatches[0]!.message}`,
				advice: [
					`Before editing, compare the design's current ports with the existing interface (the instance and the specification); if an edit renamed or removed ${ports}, restore the existing name in the design.`,
					...(edited.length ? [`Edited since the last run: ${edited.join(", ")}.`] : []),
					locked.length ? `${[...new Set(locked)].join(", ")} is protected: do not edit it; report the conflict if the interface itself is wrong.` : "Change the instance only if the existing interface itself is wrong.",
				].join(" "),
			};
		}
		const located = [...input.output.matchAll(/^(.+?):\d+(?::\d+)?:\s*(?:error|syntax error)/gim)].map((m) => norm(m[1]!.trim().split("/").at(-1)!));
		const names = (set: Set<string>) => located.filter((f) => [...set].some((b) => b === f || b.endsWith(`/${f}`)));
		if (names(benches).length) return { kind: "bench-defect", evidence: "a compile error is located in the bench file", advice: isProtected ? protectedAdvice : "Fix only the testbench's compile error, without changing its expected values or deleting checks." };
		if (located.length) return rtl("a compile error is located in a design file");
		return { kind: "unknown", evidence: "the compile error names no file", advice: "Read the compiler message and the file it names." };
	}
	if (input.reference === "fails") return bench("the bench fails against the known-good reference");
	if (input.reference === "passes") return rtl("the bench passes against the known-good reference but fails this design");
	const fp = input.fingerprint;
	if (fp?.expected !== undefined) {
		for (const text of Object.values(input.benchText)) {
			for (const m of text.matchAll(/\/\/\s*spec:\s*(\w+)\s+expected\s+(\S+)/gi)) {
				if (m[1] === fp.check && m[2] !== fp.expected) return bench(`the bench's own spec comment says ${fp.check} expects ${m[2]}, but the check expects ${fp.expected}`);
			}
		}
	}
	return { kind: "unknown", evidence: "no evidence separates a design defect from a bench defect", advice: "Inspect reset, the drive and sampling edges and the first mismatch in the waveform before another write; keep the best candidate and report the conflict if it persists." };
}

/** Passing checks, by key, with the turn they last passed. A later failure of one is a regression. */
export class PassHistory {
	private readonly passed = new Map<string, number>();
	private readonly reported = new Set<string>();

	note(key: string, ok: boolean, turn: number): string | undefined {
		if (ok) { this.passed.set(key, turn); this.reported.delete(key); return undefined; }
		const at = this.passed.get(key);
		if (at === undefined || this.reported.has(key)) return undefined;
		this.reported.add(key);
		return `Regression: ${key} passed at turn ${at} and fails after a later edit. The last passing checkpoint is turn ${at}; offer to restore it with the checkpoint restore, or repair only what changed since.`;
	}
}

export interface AfterSimInput {
	workspace: string;
	files: string[];
	ok: boolean;
	status?: string;
	text: string;
	turn: number;
	protectedFiles?: string[];
	/** When the simulation that produced this failure started. Without it no waveform is attached: its source is unknown. */
	startedAt?: number;
	/** Runs the bench against a known-good reference when one exists; true when it passes. */
	runReference?: () => Promise<boolean>;
	ja?: boolean;
}

const MAX_WAVE_CHARS = 1500;

/** Session-level debugging state: failure fingerprints, regressions and the files edited since the last run. */
export class FailureDebugger {
	private readonly guard = new LoopGuard();
	private readonly history = new PassHistory();
	private readonly edited = new Set<string>();

	noteEdit(path: string): void { this.edited.add(path); }

	async afterSim(input: AfterSimInput): Promise<{ text: string; diagnosed: boolean }> {
		const key = `sim ${input.files.join(" ")}`;
		const edited = [...this.edited];
		this.edited.clear();
		const regression = this.history.note(key, input.ok, input.turn);
		const failed = !input.ok && (input.status === "failed" || input.status === "compile-error");
		if (!failed) {
			if (input.ok) this.guard.noteFailure(undefined, "", true);
			return { text: regression ?? "", diagnosed: false };
		}
		const parts: string[] = [];
		if (regression) parts.push(regression);
		const texts: Record<string, string> = {};
		const hash = createHash("sha256");
		for (const file of input.files) {
			const text = await readFile(isAbsolute(file) ? file : join(input.workspace, file), "utf8").catch(() => "");
			hash.update(text);
			if (looksLikeTestbench(norm(file))) texts[file] = text;
		}
		const fp = input.status === "failed" ? fingerprintSimFailure(input.text, edited) : undefined;
		const diagnosis = fp ? this.guard.noteFailure(fp, hash.digest("hex")) : undefined;
		if (fp?.time) {
			const vcd = Object.values(texts).map((t) => /\$dumpfile\s*\(\s*"([^"]+)"/.exec(t)?.[1]).find(Boolean);
			// REL3-C1: only a waveform this simulation wrote is evidence for this failure; an earlier dump is withheld.
			const fresh = vcd && input.startedAt !== undefined && await stat(isAbsolute(vcd) ? vcd : join(input.workspace, vcd)).then((info) => info.mtimeMs >= input.startedAt!, () => false);
			const wave = fresh ? await waveformFailureContext(input.workspace, vcd, fp.time, input.text).catch(() => undefined) : undefined;
			if (wave) parts.push(wave.length > MAX_WAVE_CHARS ? `${wave.slice(0, MAX_WAVE_CHARS)}\n(waveform trimmed)` : wave);
		}
		const refResult = input.runReference ? await input.runReference().then((p) => (p ? "passes" : "fails") as "passes" | "fails").catch(() => undefined) : undefined;
		const verdict = classifyFailure({ status: input.status as "failed" | "compile-error", output: input.text, ...(fp ? { fingerprint: fp } : {}), benchFiles: Object.keys(texts), benchText: texts, ...(refResult ? { reference: refResult } : {}), protectedFiles: input.protectedFiles ?? [], editedFiles: edited, ...(input.ja ? { ja: true } : {}) });
		if (verdict.kind !== "unknown" || diagnosis) parts.push(`Diagnosis: ${verdict.kind} (${verdict.evidence}). ${verdict.advice}`);
		if (diagnosis) parts.push(diagnosis);
		return { text: parts.join("\n"), diagnosed: diagnosis !== undefined };
	}
}
