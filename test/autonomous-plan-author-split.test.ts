/**
 * A4.1 regression tests for staged plan authoring: contracts -> connections -> mappings.
 *
 * Assumed API (the implementer should match, or tell the test owner what differs):
 *  - `createModelHooks({ root, server, planAuthoring: "staged" | "single" })`. "single" is the existing one-shot
 *    author and stays the default. `hooks.authorPlan(ctx)` keeps its signature and still writes design/plan.json.
 *  - Staged mode runs one `runWorkflow` call per step, in order, with a workflow whose id contains
 *    "contracts", "connections" or "mappings" and whose single step declares its output file as
 *    steps[0].outputs[0].path. The model writes a JSON object of only its own section there:
 *      contracts:   { top, modules, vendor, domains, crossings }
 *      connections: { instances, connections, sources }
 *      mappings:    { traceability }
 *  - Accepted earlier sections are visible to later steps as JSON files in the step's folder (any file name).
 *  - A step is validated with only the diagnostics its section owns (domain/module/interface codes for contracts,
 *    endpoint/driver/source codes for connections, traceability codes for mappings). On rejection the next call
 *    for the same step gets only those diagnostics in workflow.task. One repair per step; at most 6 calls total.
 *  - Failure is `Error("Architecture plan rejected ...")` and nothing is promoted to design/plan.json.
 *  - After all steps, the combined plan goes through the unchanged full `validatePlan` before promotion.
 */
import { mkdtemp, readFile, readdir, rm, stat, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createModelHooks } from "../src/autonomous/agent-hooks.ts";
import { createRun } from "../src/autonomous/create-run.ts";
import type { DesignPlan } from "../src/autonomous/plan.ts";
import { runWorkflow, type RunWorkflowOptions } from "../src/index.ts";

vi.mock("../src/index.ts", () => ({ runWorkflow: vi.fn() }));

const combined = vi.hoisted(() => ({ reject: false, seen: [] as unknown[] }));
vi.mock("../src/autonomous/plan.ts", async importOriginal => {
	const original = await importOriginal<typeof import("../src/autonomous/plan.ts")>();
	return {
		...original,
		validatePlan: (plan: DesignPlan, input: Parameters<typeof original.validatePlan>[1]) => {
			const whole = Array.isArray(plan.modules) && plan.modules.length > 0 && Array.isArray(plan.connections) && plan.connections.length > 0
				&& Array.isArray(plan.traceability) && plan.traceability.length > 0;
			if (whole) combined.seen.push(plan);
			if (whole && combined.reject) {
				return { ok: false, warnings: [], errors: [{ code: "crossing_invalid", severity: "error", path: "combined", message: "combined-only defect" }] };
			}
			return original.validatePlan(plan, input);
		},
	};
});

type Step = "contracts" | "connections" | "mappings";
type Section = Record<string, unknown>;
interface Call { step: Step; n: number; task: string; files: Record<string, string> }

const root = resolve(import.meta.dirname, "..");
let runDir = "";
let control: DesignPlan;
let calls: Call[] = [];

const pick = (plan: Record<string, unknown>, keys: string[]): Section => Object.fromEntries(keys.map(k => [k, structuredClone(plan[k])]));
const good = (): Record<Step, Section> => ({
	contracts: pick(control as never, ["top", "modules", "vendor", "domains", "crossings"]),
	connections: pick(control as never, ["instances", "connections", "sources"]),
	mappings: pick(control as never, ["traceability"]),
});
// Each defect is rejected by the unchanged validator under the cited rule.
const badDomain = (): Section => { const s = good().contracts; (s.domains as Array<{ source: string }>)[0]!.source = "clk_p"; return s; }; // domain_source
const badPort = (): Section => { const s = good().connections; (s.connections as Array<{ to: { port: string } }>)[0]!.to.port = "NOPE"; return s; }; // bad_endpoint
const missingRow = (): Section => { const s = good().mappings; (s.traceability as unknown[]).shift(); return s; }; // untraced_requirement

async function readFolder(dir: string, prefix = ""): Promise<Record<string, string>> {
	const out: Record<string, string> = {};
	for (const name of await readdir(dir)) {
		const info = await stat(join(dir, name));
		if (info.isDirectory()) Object.assign(out, await readFolder(join(dir, name), prefix + name + "/"));
		else out[prefix + name] = await readFile(join(dir, name), "utf8");
	}
	return out;
}
/** Files that hold an accepted section (anything but the approved inputs), parsed. */
const sectionFiles = (files: Record<string, string>) => Object.entries(files)
	.filter(([name]) => name !== "requirements.json" && !name.startsWith("spec/") && !name.startsWith("previous"))
	.flatMap(([name, text]) => { try { return [[name, text, JSON.parse(text) as Section] as const]; } catch { return []; } });

/** Scripted model: script[step] lists section drafts by attempt; the last repeats. */
function scriptModel(script: Partial<Record<Step, Array<Section | null>>>, onCall?: (call: Call, folder: string) => Promise<void>) {
	const attempts: Record<string, number> = {};
	vi.mocked(runWorkflow).mockImplementation(async (options: RunWorkflowOptions) => {
		if (typeof options.workflow === "string") throw new Error("Expected an inline workflow.");
		const wf = options.workflow;
		const step = (["contracts", "connections", "mappings"] as const).find(s => wf.id.includes(s));
		if (!step) throw new Error("Unexpected workflow " + wf.id);
		const n = attempts[step] = (attempts[step] ?? 0) + 1;
		const call: Call = { step, n, task: wf.task, files: await readFolder(options.folder) };
		calls.push(call);
		await onCall?.(call, options.folder);
		const drafts = script[step] ?? [good()[step]];
		const out = wf.steps[0]!.outputs?.[0]?.path;
		if (!out) throw new Error("The step must declare its output file.");
		const draft = drafts[Math.min(n, drafts.length) - 1];
		if (draft) await writeFile(join(options.folder, out), JSON.stringify(draft)); // null: the model answered in prose and saved nothing
		return { status: "done", round: 1, current: null, log: [], steps: [{
			stepId: wf.steps[0]!.id, status: "passed", round: 1, text: "", ms: 1, agentContext: { traceDir: join(options.runsDir!, "worker"), skills: [] },
		}] };
	});
}

async function author(planAuthoring: "staged" | "single", remainingSeconds = 120) {
	const run = await createRun({ benchmarkDir: join(root, "examples/autonomous/led-pattern"), outDir: runDir, tools: {} });
	const hooks = createModelHooks({ root, server: "test", planAuthoring } as never);
	const promise = hooks.authorPlan!({ runDir, workspace: run.workspace, manifest: run.manifest, remainingSeconds });
	const planPath = join(run.workspace, "design/plan.json");
	return { promise, planPath, read: async () => JSON.parse(await readFile(planPath, "utf8")) as DesignPlan, promoted: () => stat(planPath).then(() => true, () => false) };
}

beforeEach(async () => {
	runDir = await mkdtemp(join(tmpdir(), "plan-staged-"));
	control = JSON.parse(await readFile(join(root, "test/fixtures/autonomous/led-pattern-plan.json"), "utf8")) as DesignPlan;
	calls = []; combined.reject = false; combined.seen = [];
	vi.mocked(runWorkflow).mockReset();
});
afterEach(async () => { await rm(runDir, { force: true, recursive: true }); });

describe("staged plan authoring", () => {
	it("authors contracts, connections, then mappings, each seeing only earlier accepted sections", async () => {
		scriptModel({});
		const run = await author("staged");
		await run.promise;
		expect(calls.map(c => c.step)).toEqual(["contracts", "connections", "mappings"]);
		const plan = await run.read();
		expect(plan.modules).toEqual(control.modules);
		expect(plan.connections).toEqual(control.connections);
		expect(plan.traceability).toEqual(control.traceability);
		expect(plan.requirementsHash).toBe(control.requirementsHash);
		const seen = (c: Call) => sectionFiles(c.files).map(([, , json]) => Object.keys(json)).flat();
		expect(seen(calls[0]!)).not.toContain("modules");
		expect(seen(calls[1]!)).toContain("modules");
		expect(seen(calls[1]!)).not.toContain("traceability");
		expect(seen(calls[2]!)).toEqual(expect.arrayContaining(["modules", "connections"]));
	});

	it("asks a step once more, with a short reminder, when it saved no usable JSON", async () => {
		scriptModel({ connections: [null, good().connections] });
		const run = await author("staged");
		await run.promise;
		const again = calls.filter(c => c.step === "connections");
		expect(again).toHaveLength(2);
		expect(again[1]!.task).toContain("Write only connections.json with write_file: valid JSON, no prose.");
		expect((await run.read()).connections).toEqual(control.connections);
	});

	it("rejects when the step saves nothing usable after the one re-ask", async () => {
		scriptModel({ connections: [null] });
		const run = await author("staged");
		await expect(run.promise).rejects.toThrow(/rejected after one repair \(connections\)/);
		expect(calls.filter(c => c.step === "connections")).toHaveLength(4);
		expect(await run.promoted()).toBe(false);
	});

	it("repairs an invalid domain reference using only domain diagnostics", async () => {
		scriptModel({ contracts: [badDomain(), good().contracts] });
		const run = await author("staged");
		await run.promise;
		const retry = calls.filter(c => c.step === "contracts")[1]!;
		expect(retry.task).toContain("domains.board_clk");
		expect(retry.task).toContain("clk_p");
		expect(retry.task).not.toContain("has no driver"); // connection diagnostics of the not-yet-authored section
		expect(retry.task).not.toContain("is not traced");
		expect(calls.map(c => c.step)).toEqual(["contracts", "contracts", "connections", "mappings"]);
		expect((await run.read()).domains).toEqual(control.domains);
	});

	it("repairs a connection to a missing port using only connection diagnostics", async () => {
		scriptModel({ connections: [badPort(), good().connections] });
		const run = await author("staged");
		await run.promise;
		const retry = calls.filter(c => c.step === "connections")[1]!;
		expect(retry.task).toContain("NOPE");
		expect(retry.task).not.toContain("domain_source");
		expect(retry.task).not.toContain("is not traced");
		expect((await run.read()).connections).toEqual(control.connections);
	});

	it("tells the connections step the top is not an instance and shows both endpoint forms", async () => {
		scriptModel({});
		const run = await author("staged");
		await run.promise;
		const task = calls.find(c => c.step === "connections")!.task;
		expect(task).toContain("The top module is not an instance: do not list it in instances.");
		expect(task).toContain('{"instance": "<instance name>", "port": "<port>"}');
		expect(task).toContain('{"port": "<port>"} (no instance) refers to a port of the parent module itself');
		expect(task).toContain('{"tie": "<tie ID>"}');
		expect(calls.find(c => c.step === "contracts")!.task).not.toContain("is not an instance");
	});

	it("names the fix when the connections draft lists the top as an instance with a null parent", async () => {
		const bad = good().connections;
		(bad.instances as unknown[]).push({ parent: null, name: control.top, module: control.top });
		scriptModel({ connections: [bad, good().connections] });
		const run = await author("staged");
		await run.promise;
		const retry = calls.filter(c => c.step === "connections")[1]!;
		expect(retry.task).toContain("instances[3]: needs parent, name and module");
		expect(retry.task).toContain("Remove the top module from instances");
		expect(retry.task).toContain("parent is the name of the enclosing module");
		expect((await run.read()).instances).toEqual(control.instances);
		// Other sections' repairs get no such hint.
		expect(calls.filter(c => c.step === "contracts")).toHaveLength(1);
	});

	it("lists the accepted contract ports with directions and the driver/sink rule in the connections step", async () => {
		scriptModel({});
		const run = await author("staged");
		await run.promise;
		const task = calls.find(c => c.step === "connections")!.task;
		expect(task).toContain("from is the driver");
		expect(task).toContain("Only these ports exist");
		const top = control.modules.find(m => m.name === control.top)!;
		const line = top.ports.map(p => (p.direction === "input" ? "in " : "out ") + p.name + (p.width > 1 ? "[" + (p.width - 1) + ":0]" : "")).join(", ");
		expect(task).toContain(control.top + ": " + line);
		expect(calls.find(c => c.step === "contracts")!.task).not.toContain("Only these ports exist");
	});

	it("lists the real ports for an unknown port and says to swap an input used as a driver", async () => {
		const bad = good().connections;
		const conns = bad.connections as Array<{ from: { port: string }; to: { instance?: string; port: string } }>;
		conns.push({ parent: control.top, from: { port: "en" }, to: { instance: "u_core", port: "en" } } as never);
		conns[0]!.from = { instance: "u_ibufds", port: "I" } as never;
		scriptModel({ connections: [bad, good().connections] });
		const run = await author("staged");
		await run.promise;
		const retry = calls.filter(c => c.step === "connections")[1]!;
		expect(retry.task).toContain("Module " + control.top + " has only these ports: ");
		expect(retry.task).toContain("swap from and to");
		expect(retry.task).toContain("Only these ports exist");
	});

	it("lists the accepted module files and says sources must be exactly those (plus vendor simulation models)", async () => {
		scriptModel({});
		const run = await author("staged");
		await run.promise;
		const task = calls.find(c => c.step === "connections")!.task;
		expect(task).toContain("Source paths must be exactly these files");
		for (const m of control.modules) expect(task).toContain(m.name + ": " + m.file);
		expect(task).toContain("sim/ibufds_model.sv");
		expect(calls.find(c => c.step === "contracts")!.task).not.toContain("Source paths must be");
	});

	it("lists the allowed source files when a source is not a planned module file", async () => {
		const bad = good().connections;
		(bad.sources as { synthesis: string[] }).synthesis.push("diff_clk_buffer.v");
		scriptModel({ connections: [bad, good().connections] });
		const run = await author("staged");
		await run.promise;
		const retry = calls.filter(c => c.step === "connections")[1]!;
		expect(retry.task).toContain("is not the file of any planned module");
		expect(retry.task).toContain("Allowed synthesis sources: " + control.modules.map(m => m.file).join(", "));
		expect(retry.task).toContain("Allowed simulation sources: ");
		expect(retry.task).toContain("sim/ibufds_model.sv");
	});

	it("repairs a missing requirement mapping using only traceability diagnostics", async () => {
		scriptModel({ mappings: [missingRow(), good().mappings] });
		const run = await author("staged");
		await run.promise;
		const retry = calls.filter(c => c.step === "mappings")[1]!;
		expect(retry.task).toContain("traceability.CORE.RESET-PRIORITY");
		expect(retry.task).not.toContain("NOPE");
		expect(retry.task).not.toContain("has no driver");
		expect((await run.read()).traceability).toEqual(control.traceability);
	});

	it("corrects one defect in every step within the total budget of six calls", async () => {
		scriptModel({ contracts: [badDomain(), good().contracts], connections: [badPort(), good().connections], mappings: [missingRow(), good().mappings] });
		const run = await author("staged");
		await run.promise;
		expect(calls).toHaveLength(6);
		expect(await run.promoted()).toBe(true);
	});

	it("keeps an accepted section byte-identical while a later section is repaired", async () => {
		const tamper = async (call: Call, folder: string) => {
			// A worker that rewrites the accepted section on disk must not change the final plan.
			if (call.step === "connections" && call.n === 2) for (const [name] of sectionFiles(call.files)) {
				await writeFile(join(folder, name), JSON.stringify({ modules: [], domains: [] }));
			}
		};
		scriptModel({ connections: [badPort(), good().connections] }, tamper);
		const run = await author("staged");
		await run.promise;
		const [first, retry] = calls.filter(c => c.step === "connections");
		const accepted = (c: Call) => sectionFiles(c.files).filter(([, , json]) => "modules" in json).map(([name, text]) => [name, text]);
		expect(accepted(first!)).toHaveLength(1);
		expect(accepted(retry!)).toEqual(accepted(first!)); // identical names and bytes
		const plan = await run.read();
		expect(plan.modules).toEqual(control.modules);
		expect(plan.domains).toEqual(control.domains);
		expect(calls.filter(c => c.step === "contracts")).toHaveLength(1); // the accepted step is not re-run
	});

	describe("connections may add modules the contracts did not declare", () => {
		// A new single-domain module the contracts did not declare, clocked from the board clock.
		const EXTRA = "status_stage";
		const withoutSync = (): Section => good().contracts;
		const sync = (): Record<string, unknown> => ({
			name: EXTRA, file: "rtl/status_stage.sv", owner: "worker-top", role: "core",
			ports: [{ name: "clk", direction: "input", width: 1, kind: "clock", domain: "board_clk" }],
			contract: { obligations: [{ id: "O1", text: "Observe the board clock.", requirements: ["TOP.RESET-SYNCHRONIZER"] }] },
		});
		const adding = (...modules: unknown[]): Section => {
			const s = good().connections;
			(s.instances as unknown[]).push({ parent: control.top, name: "u_stat", module: EXTRA });
			(s.connections as unknown[]).push({ parent: control.top, from: { instance: "u_ibufds", port: "O" }, to: { instance: "u_stat", port: "clk" } });
			const src = s.sources as { synthesis: string[]; simulation: string[] };
			src.synthesis.push("rtl/status_stage.sv"); src.simulation.push("rtl/status_stage.sv");
			return { addModules: modules, ...s };
		};
		const contractsOf = (c: Call) => sectionFiles(c.files).find(([, , json]) => "modules" in json)!;

		it("accepts addModules from the connections step and keeps the module in the final plan", async () => {
			scriptModel({ contracts: [withoutSync()], connections: [adding(sync())] });
			const run = await author("staged");
			await run.promise;
			expect(calls.map(c => c.step)).toEqual(["contracts", "connections", "mappings"]);
			const plan = await run.read() as unknown as Record<string, unknown>;
			expect((plan.modules as Array<{ name: string }>).map(m => m.name).sort()).toEqual([...control.modules.map(m => m.name), EXTRA].sort());
			expect(plan.connections).toHaveLength(control.connections.length + 1);
			expect(plan).not.toHaveProperty("addModules");
			expect(contractsOf(calls.find(c => c.step === "mappings")!)[2].modules).toContainEqual(sync());
			expect(calls.find(c => c.step === "connections")!.task).toContain("addModules");
		});

		it("rejects an addModules entry that redefines an accepted module", async () => {
			const changed = structuredClone(control.modules.find(m => m.name === "reset_sync")) as unknown as { ports: unknown[] };
			changed.ports.pop();
			scriptModel({ contracts: [withoutSync()], connections: [adding(sync(), changed), adding(sync())] });
			const run = await author("staged");
			await run.promise;
			const retry = calls.filter(c => c.step === "connections")[1]!;
			expect(retry.task).toContain("addModules[1]");
			expect(retry.task).toContain("reset_sync is already accepted");
			expect(calls.map(c => c.step)).toEqual(["contracts", "connections", "connections", "mappings"]);
		});

		it("gives a contracts-style diagnostic for an invalid added module", async () => {
			const bad = sync() as unknown as { ports: Array<{ domain: string }> };
			bad.ports[0]!.domain = "no_such_domain";
			scriptModel({ contracts: [withoutSync()], connections: [adding(bad), adding(sync())] });
			const run = await author("staged");
			await run.promise;
			const retry = calls.filter(c => c.step === "connections")[1]!;
			expect(retry.task).toContain("status_stage.clk");
			expect(retry.task).toContain("no_such_domain");
			expect(retry.task).not.toContain("is not traced");
		});

		describe("crossings", () => {
			const SYNC = "reset_sync";
			const noSync = (): Section => {
				const s = good().contracts;
				s.modules = (s.modules as Array<{ name: string }>).filter(m => m.name !== SYNC);
				s.crossings = [];
				return s;
			};
			const syncModule = () => structuredClone(control.modules.find(m => m.name === SYNC)) as unknown as Record<string, unknown>;
			const reply = (extra: Section): Section => ({ ...extra, ...good().connections });

			it("accepts a two-domain module added with its crossing, and keeps both in the final plan", async () => {
				scriptModel({ contracts: [noSync()], connections: [reply({ addModules: [syncModule()], addCrossings: structuredClone(control.crossings) })] });
				const run = await author("staged");
				await run.promise;
				expect(calls.map(c => c.step)).toEqual(["contracts", "connections", "mappings"]);
				const plan = await run.read();
				expect(plan.crossings).toEqual(control.crossings);
				expect(plan.modules.map(m => m.name).sort()).toEqual(control.modules.map(m => m.name).sort());
				expect(calls.find(c => c.step === "connections")!.task).toContain("addCrossings");
			});

			it("names addCrossings when a two-domain module is added without its crossing", async () => {
				scriptModel({ contracts: [noSync()], connections: [
					reply({ addModules: [syncModule()] }),
					reply({ addModules: [syncModule()], addCrossings: structuredClone(control.crossings) }),
				] });
				const run = await author("staged");
				await run.promise;
				const retry = calls.filter(c => c.step === "connections")[1]!;
				expect(retry.task).toContain("no declared crossing");
				expect(retry.task).toContain("addCrossings");
				expect((await run.read()).crossings).toEqual(control.crossings);
			});

			it("rejects an addCrossings entry that redefines an accepted crossing", async () => {
				const changed = { ...structuredClone(control.crossings[0]!), kind: "other" };
				scriptModel({ connections: [reply({ addCrossings: [changed] }), good().connections] });
				const run = await author("staged");
				await run.promise;
				const retry = calls.filter(c => c.step === "connections")[1]!;
				expect(retry.task).toContain("addCrossings[0]");
				expect(retry.task).toContain("reset_to_board_clk is already accepted");
				expect((await run.read()).crossings).toEqual(control.crossings);
			});
		});

		it("leaves accepted contracts byte-identical when a bad addition is repaired", async () => {
			const changed = structuredClone(control.modules.find(m => m.name === "reset_sync")) as unknown as { file: string };
			changed.file = "rtl/other.sv";
			scriptModel({ contracts: [withoutSync()], connections: [adding(changed), adding(sync())] });
			const run = await author("staged");
			await run.promise;
			const [first, retry] = calls.filter(c => c.step === "connections");
			expect(contractsOf(retry!)[1]).toBe(contractsOf(first!)[1]);
			const before = JSON.parse(contractsOf(first!)[1]).modules as unknown[];
			const after = contractsOf(calls.find(c => c.step === "mappings")!)[2].modules as unknown[];
			expect(after.slice(0, before.length)).toEqual(before);
			expect(after).toHaveLength(before.length + 1);
		});
	});

	it("fails explicitly when repairs exhaust the call budget, and promotes nothing", async () => {
		scriptModel({ connections: [badPort()] });
		const run = await author("staged");
		await expect(run.promise).rejects.toThrow(/Architecture plan rejected/);
		await expect(run.promise).rejects.toThrow(/NOPE/);
		expect(calls.length).toBeLessThanOrEqual(6);
		expect(calls.map(c => c.step)).toEqual(["contracts", "connections", "connections"]);
		expect(await run.promoted()).toBe(false);
	});

	it("fails before any model call when the time budget is spent", async () => {
		scriptModel({});
		const run = await author("staged", 0);
		await expect(run.promise).rejects.toThrow(/time budget/);
		expect(calls).toHaveLength(0);
		expect(await run.promoted()).toBe(false);
	});

	it("runs the full validator on the combined plan before promotion and can reject it", async () => {
		combined.reject = true;
		scriptModel({}); // every section passes on its own
		const run = await author("staged");
		await expect(run.promise).rejects.toThrow(/combined-only defect/);
		expect(calls.map(c => c.step)).toEqual(["contracts", "connections", "mappings"]);
		expect(combined.seen.length).toBeGreaterThan(0);
		expect(await run.promoted()).toBe(false);
	});

	it("still runs the single-shot author when selected (baseline)", async () => {
		vi.mocked(runWorkflow).mockImplementation(async (options: RunWorkflowOptions) => {
			if (typeof options.workflow === "string") throw new Error("Expected an inline workflow.");
			calls.push({ step: "contracts", n: calls.length + 1, task: options.workflow.task, files: {} });
			await mkdir(join(options.runsDir!, "worker"), { recursive: true });
			await writeFile(join(options.folder, "plan.json"), JSON.stringify(control));
			return { status: "done", round: 1, current: null, log: [], steps: [{
				stepId: "plan", status: "passed", round: 1, text: "", ms: 1, agentContext: { traceDir: join(options.runsDir!, "worker"), skills: [] },
			}] };
		});
		const run = await author("single");
		await run.promise;
		expect(calls).toHaveLength(1);
		expect(calls[0]!.task).toContain("Plan fields: top (module name), modules");
		expect((await run.read()).modules).toEqual(control.modules);
	});
});
