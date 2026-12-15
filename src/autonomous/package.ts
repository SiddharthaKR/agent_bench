import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { copyFile, mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { checkAuthorship, AUTHORED_FILE } from "./authored.ts";
import { sha256, takeInventory, workspaceRevision, findEvaluatorLeaks, type CleanStartManifest } from "./clean-start.ts";
import { verifyFreeze } from "./checks.ts";
import { digestOf, gateEvidence, gateInputs, isBuildGate, latestBuildId, type FileHash, type GateRecord } from "./gates.ts";
import { collectContext, evaluateGate, type BuildSpec } from "./impl-gates.ts";
import { signoffFromGates } from "../fpga/signoff.ts";
import type { DesignPlan } from "./plan.ts";

/**
 * A6 delivery package. A reviewable directory that holds the original specification, requirements, design plan, RTL, public tests,
 * constraints, dependency manifest, build scripts, tool versions, reports, logs, artifact hashes and a requirement-by-requirement
 * verdict. It is built in a temporary folder and renamed into place only after package-manifest.json (written last) lists every
 * file with its hash, so a half-written package is never mistaken for a delivery.
 */
export const GATE_RESULTS_FILE = "gate-results.json";
export const PACKAGE_MANIFEST = "package-manifest.json";
export type PackageRole = "spec" | "requirements" | "plan" | "rtl" | "sim_model" | "public_test" | "check_driver" | "build_script" | "constraints" | "project" | "report" | "log" | "bitstream" | "verdict" | "metadata";
/** Roles the clean rebuild copies. Everything else is evidence and is regenerated. */
export const DELIVERED_ROLES: PackageRole[] = ["spec", "plan", "rtl", "sim_model", "public_test", "check_driver", "build_script", "constraints", "project"];
export interface PackageFile { path: string; sha256: string; bytes: number; role: PackageRole }
export interface PackageProblem { code: string; detail: string; gate?: string; path?: string }
export interface GateResultsFile { schema: 1; revision: string; gates: GateRecord[] }

export interface PackageManifest {
	schema: 1;
	complete: true;
	createdAt: string;
	packageHash: string;
	benchmark: { id: string; version: number };
	revision: string;
	target: { part: string; top: string; board: string };
	requirementsHash: string;
	planHash: string;
	files: PackageFile[];
	/** What the package deliberately leaves out. */
	excluded: string[];
}

const RESTRICTED = /\.(dcp|xci|xcix|bd|edf|edn|ngc|xpr|ltx|pb|jou)$|(^|\/)(vendor|ip|unisim|secureip|\.Xil)(\/|$)/i;
const SECRETS = /(^|\/)(\.env[^/]*|config\.local\.json|[^/]*credential[^/]*|[^/]*\.(pem|key|pfx)|id_rsa[^/]*|[^/]*token[^/]*)$/i;
export const EXCLUDED = ["evaluator material and private judges", "credentials and local configuration", "restricted vendor files (IP, checkpoints, secure libraries)", ".build products beyond the declared reports and the bitstream", "workflow definitions and model traces"];

export function roleOf(path: string): PackageRole {
	if (path === PACKAGE_MANIFEST) return "metadata";
	if (/^spec\//.test(path)) return "spec";
	if (path === "requirements.json") return "requirements";
	if (path === "design/plan.json") return "plan";
	if (/^rtl\//.test(path)) return "rtl";
	if (/^sim\//.test(path)) return "sim_model";
	if (/^checks\/build\.(json|tcl)$/.test(path)) return "build_script";
	if (/^checks\/.+\.(sv|v|svh)$/.test(path)) return "public_test";
	if (/^checks\//.test(path)) return "check_driver";
	if (/^constraints\//.test(path)) return "constraints";
	if (path === "project.json" || path === "factory/goal.json") return "project";
	if (/^evidence\/bitstream\//.test(path)) return "bitstream";
	if (/^evidence\/build\//.test(path)) return "report";
	if (/^evidence\/logs\//.test(path)) return "log";
	if (/^verdict\./.test(path)) return "verdict";
	return "metadata";
}

const TRANSIENT_RENAME = new Set(["EPERM", "EACCES", "EBUSY"]);
/**
 * Rename that tolerates a transient Windows lock (antivirus, indexer) on the folder or a file inside it. Only EPERM, EACCES and
 * EBUSY are retried, 5 tries with 50/100/200/400 ms waits (750 ms in total). Any other error, or the last failure, is thrown as is.
 */
export async function renameWithRetry(from: string, to: string, io: { rename?: (a: string, b: string) => Promise<void>; sleep?: (ms: number) => Promise<void> } = {}): Promise<void> {
	const move = io.rename ?? rename;
	const sleep = io.sleep ?? ((ms: number) => new Promise<void>(r => setTimeout(r, ms)));
	for (let attempt = 0; ; attempt++) {
		try { return await move(from, to); } catch (e) {
			if (attempt >= 4 || !TRANSIENT_RENAME.has((e as NodeJS.ErrnoException).code ?? "")) throw e;
			await sleep(50 * 2 ** attempt);
		}
	}
}

async function readJson<T>(path: string): Promise<T> { return JSON.parse(await readFile(path, "utf8")) as T; }
const idOf = (g: GateRecord) => g.gate;

// ---------------------------------------------------------------- evidence verification (before packaging)

/** Deliverable workspace paths: every source file except build products, workflow definitions and the model's scratch. */
export async function deliverablePaths(workspace: string): Promise<string[]> {
	const { files } = await takeInventory(workspace);
	return files.map(f => f.path).filter(p => !/^(\.build|\.Xil)(\/|$)/.test(p) && !/^workflow[^/]*\.json$/.test(p) && !/^scaffold\//.test(p)).sort();
}

interface Goal { goalChecks: string[]; requirements: { id: string; checks: string[] }[] }

/**
 * Every reason the run's evidence cannot be packaged. Each gate result must exist, have passed, belong to the delivered revision,
 * and still match the hashes of the inputs it read and the reports and artifact it produced. Build gates are judged again from
 * the reports on disk. Nothing here trusts a recorded pass.
 */
export async function verifyRunEvidence(runDir: string, options: { evaluatorDir?: string } = {}): Promise<{ problems: PackageProblem[]; records: GateRecord[]; revision: string }> {
	const ws = join(runDir, "workspace");
	const problems: PackageProblem[] = [];
	const manifest = await readJson<CleanStartManifest>(join(runDir, "manifest.json"));
	const goal = await readJson<Goal>(join(ws, "factory/goal.json"));
	const revision = await workspaceRevision(ws);
	const freeze = await verifyFreeze(ws, manifest);
	for (const p of freeze.problems) problems.push({ code: "freeze_broken", detail: p, path: p.split(" ")[0] });
	const authorship = await checkAuthorship(runDir);
	for (const p of authorship.problems) problems.push({ code: p.code, detail: `${p.detail} Hidden changes make the run assisted; the package is refused.`, path: p.path });
	if (options.evaluatorDir) {
		// A scripted control legitimately delivers evaluator files and is labelled scripted. Any other author must not hold a copy.
		const authored = existsSync(join(runDir, AUTHORED_FILE)) ? (await readJson<{ entries: { path: string; author: string }[] }>(join(runDir, AUTHORED_FILE))).entries : [];
		const scripted = new Set([...authored.filter(e => e.author === "scripted").map(e => e.path), ...(manifest.scaffold?.files ?? []).filter(f => f.provenance === "scripted").map(f => f.path)]);
		for (const l of await findEvaluatorLeaks(ws, options.evaluatorDir)) if (!scripted.has(l.path)) problems.push({ code: "evaluator_leak", detail: l.detail, path: l.path });
	}
	for (const path of await deliverablePaths(ws)) {
		if (RESTRICTED.test(path)) problems.push({ code: "restricted_file", detail: `${path} is a restricted vendor or tool file and cannot be delivered.`, path });
		if (SECRETS.test(path)) problems.push({ code: "credential_file", detail: `${path} looks like a credential or local configuration file.`, path });
	}

	const resultsFile = join(runDir, GATE_RESULTS_FILE);
	const records = existsSync(resultsFile) ? (await readJson<GateResultsFile>(resultsFile)).gates : [];
	if (!existsSync(resultsFile)) problems.push({ code: "gate_missing", detail: "gate-results.json is missing: no gate has been run for this run." });
	const required = [...new Set([...manifest.requiredGates, ...goal.goalChecks, ...records.map(r => r.gate)])];
	for (const gate of required) {
		const rec = records.find(r => idOf(r) === gate);
		if (!rec) { if (existsSync(resultsFile)) problems.push({ code: "gate_missing", gate, detail: `Required gate ${gate} has no result.` }); continue; }
		if (!rec.passed) { problems.push({ code: "gate_failed", gate, detail: `Gate ${gate} failed (exit ${rec.exitCode}).` }); continue; }
		if (rec.revision !== revision || rec.revisionAfter !== revision) problems.push({ code: "stale_evidence", gate, detail: `Gate ${gate} ran on revision ${rec.revision.slice(0, 12)} but the delivered sources are ${revision.slice(0, 12)}; the result is stale.` });
		for (const now of await gateInputs(ws, gate)) {
			const then = rec.inputs.find(i => i.path === now.path);
			if (then?.sha256 === now.sha256) continue;
			const what = !then ? "was not an input of the recorded result" : now.sha256 === "missing" ? "is now missing" : "changed after the result was produced";
			problems.push({ code: /\.xdc$/.test(now.path) ? "altered_constraint" : "stale_evidence", gate, path: now.path, detail: `${now.path} ${what}; the ${gate} result is bound to sha256 ${then?.sha256.slice(0, 12) ?? "none"} and the file has ${now.sha256.slice(0, 12)}.` });
		}
		if (isBuildGate(gate)) {
			const spec = await readJson<BuildSpec>(join(ws, "checks/build.json"));
			const latest = await latestBuildId(ws, spec.buildDir);
			if (rec.buildId && latest !== rec.buildId) problems.push({ code: "stale_evidence", gate, detail: `Gate ${gate} judged build ${rec.buildId} but the latest build is ${latest ?? "none"}.` });
			const now = await gateEvidence(ws, gate);
			for (const ev of rec.evidence) {
				const cur = now.files.find(f => f.path === ev.path);
				if (cur?.sha256 === ev.sha256 && ev.sha256 !== "missing") continue;
				const bit = /\.bit$/.test(ev.path);
				const missing = ev.sha256 === "missing" || cur?.sha256 === "missing";
				problems.push({
					code: missing ? (bit ? "missing_artifact" : "missing_report") : bit ? "swapped_artifact" : "stale_evidence", gate, path: ev.path,
					detail: missing ? `${ev.path} is missing, so ${gate} cannot be judged.` : `${ev.path} differs from the file the ${gate} gate judged (recorded ${ev.sha256.slice(0, 12)}, now ${cur?.sha256.slice(0, 12)}).${bit ? " The bitstream was replaced after the build." : ""}`,
				});
			}
			const verdict = evaluateGate(gate as "synth", collectContext(spec, ws));
			for (const p of verdict.problems) problems.push({ code: "rejudge_failed", gate, detail: `Judging the ${gate} reports again fails: ${p}` });
			if (gate === "bitstream") {
				const so = signoffFromGates(spec, collectContext(spec, ws));
				if (so.status !== "signed-off") problems.push({ code: "signoff_not_established", gate, detail: `Signoff is ${so.status}: ${[...so.failed, ...so.unverified].join("; ")}` });
			}
		}
	}
	return { problems, records, revision };
}

// ---------------------------------------------------------------- verdict table

export interface VerdictCheck { gate: string; passed: boolean; evidence: FileHash[]; revision: string; inputsDigest: string }
export interface VerdictRow { id: string; mandatory: boolean; statement: string; verdict: "pass" | "fail" | "unchecked"; checks: VerdictCheck[] }

interface RequirementsFile { requirements: { id: string; mandatory?: boolean; statement?: string; acceptance?: { gate?: string; check?: string } }[] }

/** Package-relative evidence files for one gate. */
function evidenceFor(rec: GateRecord, top: string): FileHash[] {
	const out: FileHash[] = [{ path: `evidence/logs/${rec.gate}.log`, sha256: sha256(rec.output) }];
	for (const e of rec.evidence) {
		const name = e.path.split("/").pop()!;
		out.push({ path: name === `${top}.bit` ? `evidence/bitstream/${name}` : `evidence/build/${name}`, sha256: e.sha256 });
	}
	return out;
}

export function buildVerdict(input: { requirements: RequirementsFile["requirements"]; goal: Goal; records: GateRecord[]; top: string }): VerdictRow[] {
	return input.requirements.map(r => {
		const gates = input.goal.requirements.find(x => x.id === r.id)?.checks ?? (r.acceptance?.gate ? [r.acceptance.gate] : []);
		const checks: VerdictCheck[] = gates.flatMap(g => {
			const rec = input.records.find(x => x.gate === g);
			return rec ? [{ gate: g, passed: rec.passed, evidence: evidenceFor(rec, input.top), revision: rec.revision, inputsDigest: rec.inputsDigest }] : [{ gate: g, passed: false, evidence: [], revision: "", inputsDigest: "" }];
		});
		const verdict: VerdictRow["verdict"] = checks.length === 0 ? "unchecked" : checks.every(c => c.passed) ? "pass" : "fail";
		return { id: r.id, mandatory: r.mandatory !== false, statement: r.statement ?? "", verdict, checks };
	});
}

export function renderVerdict(rows: VerdictRow[], revision: string): string {
	const lines = [`# Requirement verdict`, ``, `Delivered revision ${revision}`, ``, `| Requirement | Check | Result | Evidence | Revision |`, `|---|---|---|---|---|`];
	for (const r of rows) {
		if (!r.checks.length) lines.push(`| ${r.id} | none | UNCHECKED | none | |`);
		for (const c of r.checks) lines.push(`| ${r.id} | gate:${c.gate} | ${c.passed ? "PASS" : "FAIL"} | ${c.evidence.map(e => e.path).join(", ") || "none"} | ${c.revision.slice(0, 12)} |`);
	}
	return lines.join("\n") + "\n";
}

// ---------------------------------------------------------------- build the package

export interface BuildPackageOptions {
	runDir: string;
	outDir: string;
	evaluatorDir?: string;
	now?: Date;
	/** Test seam: runs after every file is written and before the folder is renamed into place. */
	beforeCommit?: (tempDir: string) => Promise<void> | void;
}
export type BuildPackageResult = { status: "packaged"; outDir: string; manifest: PackageManifest } | { status: "rejected"; problems: PackageProblem[] };

function vivadoVersion(log: string): string | undefined { return /Vivado v([\d.]+)/.exec(log)?.[1]; }

export async function buildPackage(options: BuildPackageOptions): Promise<BuildPackageResult> {
	const runDir = options.runDir;
	const ws = join(runDir, "workspace");
	if (existsSync(options.outDir)) return { status: "rejected", problems: [{ code: "package_exists", detail: `${options.outDir} already exists; a package is never overwritten.` }] };
	const verified = await verifyRunEvidence(runDir, { evaluatorDir: options.evaluatorDir });
	if (verified.problems.length) return { status: "rejected", problems: verified.problems };
	const { records, revision } = verified;
	const manifest = await readJson<CleanStartManifest>(join(runDir, "manifest.json"));
	const goal = await readJson<Goal>(join(ws, "factory/goal.json"));
	const plan = await readJson<DesignPlan>(join(ws, "design/plan.json"));
	const spec = await readJson<BuildSpec>(join(ws, "checks/build.json"));
	const requirements = await readJson<RequirementsFile & { requirementsHash: string }>(join(runDir, "requirements.json"));
	const rows = buildVerdict({ requirements: requirements.requirements, goal, records, top: spec.top });
	const failing = rows.filter(r => r.mandatory && r.verdict !== "pass");
	if (failing.length) return { status: "rejected", problems: failing.map(r => ({ code: "requirement_unverified", detail: `Requirement ${r.id} is ${r.verdict}: ${r.checks.filter(c => !c.passed).map(c => c.gate).join(", ") || "no check maps to it"}.` })) };

	const temp = `${options.outDir}.partial-${randomBytes(4).toString("hex")}`;
	await mkdir(temp, { recursive: true });
	try {
		const put = async (path: string, content: string | Uint8Array) => { await mkdir(dirname(join(temp, path)), { recursive: true }); await writeFile(join(temp, path), content); };
		const copy = async (from: string, to: string) => { await mkdir(dirname(join(temp, to)), { recursive: true }); await copyFile(from, join(temp, to)); };
		for (const path of await deliverablePaths(ws)) await copy(join(ws, path), path);
		await copy(join(runDir, "requirements.json"), "requirements.json");
		const build = records.find(r => r.gate === "bitstream")?.buildId ?? records.find(r => r.buildId)?.buildId;
		if (!build) throw new Error("No build id in the gate results.");
		const buildDir = join(ws, spec.buildDir, build);
		for (const f of await readdir(buildDir)) {
			if (/\.(rpt|log)$/.test(f) || f === "summary.json") await copy(join(buildDir, f), `evidence/build/${f}`);
		}
		await copy(join(buildDir, `${spec.top}.bit`), `evidence/bitstream/${spec.top}.bit`);
		for (const r of records) await put(`evidence/logs/${r.gate}.log`, r.output);
		await put(`evidence/${GATE_RESULTS_FILE}`, JSON.stringify({ schema: 1, revision, gates: records } satisfies GateResultsFile, null, "\t") + "\n");
		const bitSha = sha256(await readFile(join(buildDir, `${spec.top}.bit`)));
		const summary = await readJson<{ vivado: string; elapsedSec: number; inputsHash: string }>(join(buildDir, "summary.json"));
		const log = await readFile(join(buildDir, "vivado.log"), "utf8");
		await put("dependencies.json", JSON.stringify({
			schema: 1,
			tools: { ...manifest.allowedDependencies.tools, vivadoVersionFromLog: vivadoVersion(log) ?? null, vivadoExecutable: summary.vivado },
			vendorPrimitives: plan.vendor.map(v => ({ name: v.name, kind: v.kind, library: v.library, simModel: v.simModel?.file ?? null, usedBy: plan.instances.filter(i => i.module === v.name).map(i => `${i.parent}/${i.name}`) })),
			synthesisSources: plan.sources.synthesis, simulationSources: plan.sources.simulation,
			target: { part: spec.part, top: spec.top, board: plan.target.board, boardRevision: plan.target.boardRevision },
			note: "Vendor primitives are instantiated by name and resolved by the tool's own libraries. No vendor library or IP files are included.",
		}, null, "\t") + "\n");
		await put("provenance.json", JSON.stringify({
			schema: 1, benchmark: manifest.benchmark, inputHash: manifest.inputHash, modelSettings: manifest.modelSettings, budgets: manifest.budgets,
			requiredGates: manifest.requiredGates, scaffold: manifest.scaffold, authored: existsSync(join(runDir, AUTHORED_FILE)) ? await readJson(join(runDir, AUTHORED_FILE)) : null,
			build: { id: build, bitstreamSha256: bitSha, elapsedSec: summary.elapsedSec, inputsHash: summary.inputsHash },
		}, null, "\t") + "\n");
		await put("verdict.json", JSON.stringify({ schema: 1, revision, requirements: rows }, null, "\t") + "\n");
		await put("verdict.md", renderVerdict(rows, revision));

		const listed = (await takeInventory(temp)).files;
		const files: PackageFile[] = listed.map(f => ({ path: f.path, sha256: f.sha256, bytes: f.bytes, role: roleOf(f.path) })).sort((a, b) => a.path < b.path ? -1 : 1);
		const pm: PackageManifest = {
			schema: 1, complete: true, createdAt: (options.now ?? new Date()).toISOString(), packageHash: digestOf(files),
			benchmark: { id: manifest.benchmark.id, version: manifest.benchmark.version }, revision, target: { part: spec.part, top: spec.top, board: plan.target.board },
			requirementsHash: requirements.requirementsHash, planHash: manifest.scaffold?.planHash ?? "", files, excluded: EXCLUDED,
		};
		await options.beforeCommit?.(temp);
		await put(PACKAGE_MANIFEST, JSON.stringify(pm, null, "\t") + "\n");
		await renameWithRetry(temp, options.outDir);
		return { status: "packaged", outDir: options.outDir, manifest: pm };
	} catch (e) {
		await rm(temp, { recursive: true, force: true });
		throw e;
	}
}

// ---------------------------------------------------------------- verify a package on disk

/** Check a package folder against its own manifest: complete, every file present with its hash, nothing extra. */
export async function verifyPackage(packageDir: string): Promise<{ problems: PackageProblem[]; manifest?: PackageManifest }> {
	const problems: PackageProblem[] = [];
	const manifestPath = join(packageDir, PACKAGE_MANIFEST);
	if (!existsSync(packageDir)) return { problems: [{ code: "package_missing", detail: `${packageDir} does not exist.` }] };
	if (!existsSync(manifestPath)) return { problems: [{ code: "incomplete_package", detail: `${PACKAGE_MANIFEST} is missing: the package was never completed (interrupted publication).` }] };
	let manifest: PackageManifest;
	try { manifest = await readJson<PackageManifest>(manifestPath); } catch { return { problems: [{ code: "incomplete_package", detail: `${PACKAGE_MANIFEST} is not valid JSON: the write was interrupted.` }] }; }
	if (manifest.complete !== true) problems.push({ code: "incomplete_package", detail: "The manifest is not marked complete." });
	if (digestOf(manifest.files) !== manifest.packageHash) problems.push({ code: "package_hash_mismatch", detail: "The manifest's file list does not match its package hash." });
	for (const f of manifest.files) {
		const abs = join(packageDir, f.path);
		if (!existsSync(abs)) { problems.push({ code: "file_missing", path: f.path, detail: `${f.path} is listed in the manifest but missing from the package.` }); continue; }
		if ((await stat(abs)).size !== f.bytes) { problems.push({ code: "hash_mismatch", path: f.path, detail: `${f.path} has a different size than the manifest records (${f.bytes} bytes).` }); continue; }
		const now = sha256(await readFile(abs));
		if (now !== f.sha256) problems.push({ code: f.role === "constraints" ? "altered_constraint" : f.role === "bitstream" ? "swapped_artifact" : "hash_mismatch", path: f.path, detail: `${f.path} changed after packaging: manifest sha256 ${f.sha256.slice(0, 12)}, file ${now.slice(0, 12)}.` });
	}
	const listed = new Set(manifest.files.map(f => f.path));
	for (const f of (await takeInventory(packageDir)).files) if (f.path !== PACKAGE_MANIFEST && !listed.has(f.path)) problems.push({ code: "unlisted_file", path: f.path, detail: `${f.path} is in the package but not in the manifest.` });
	// The bitstream the verdict cites must be the one in the package.
	const results = join(packageDir, "evidence", GATE_RESULTS_FILE);
	if (existsSync(results)) {
		const gates = (await readJson<GateResultsFile>(results)).gates;
		const bitGate = gates.find(g => g.gate === "bitstream");
		const bit = bitGate?.evidence.find(e => e.path.endsWith(".bit"));
		const packaged = manifest.files.find(f => f.role === "bitstream");
		if (bit && packaged && bit.sha256 !== packaged.sha256) problems.push({ code: "swapped_artifact", path: packaged.path, detail: `The bitstream gate judged sha256 ${bit.sha256.slice(0, 12)} but the package holds ${packaged.sha256.slice(0, 12)}.` });
	}
	return { problems, manifest };
}

export function renderPackageListing(manifest: PackageManifest): string {
	const w = Math.max(...manifest.files.map(f => f.path.length));
	return [`Package ${manifest.packageHash.slice(0, 16)} for ${manifest.benchmark.id} (${manifest.target.part}, top ${manifest.target.top}, revision ${manifest.revision.slice(0, 12)})`,
		...manifest.files.map(f => `  ${f.role.padEnd(12)} ${f.path.padEnd(w)}  ${String(f.bytes).padStart(9)}  ${f.sha256.slice(0, 12)}`)].join("\n");
}
