import type { ArtifactKind, ArtifactPort, Workflow, WorkflowStep } from "../../../src/shared/api.ts";

export interface WorkflowGraphOptions {
	serverIds?: readonly string[];
	defaultServer?: string;
	projectCommandNames?: readonly string[];
	agentIds?: readonly string[];
	existingFiles?: readonly string[];
	task?: string;
	/** Optional file timestamps for stale-evidence detection. */
	artifacts?: Record<string, { exists?: boolean; mtimeMs?: number }>;
	/** Optional parsed HDL module interfaces keyed by project-relative path. */
	moduleInterfaces?: Record<string, { moduleName?: string; ports?: readonly string[] }>;
}

export interface WorkflowGraphIssue {
	severity: "error" | "warning";
	message: string;
	stepId?: string;
}

type ConnectionResult = { ok: true; workflow: Workflow } | { ok: false; error: string };

function executionStages(steps: readonly WorkflowStep[]): WorkflowStep[][] {
	const stages: WorkflowStep[][] = [];
	for (const step of steps) {
		const group = step.parallel?.trim();
		const prior = stages.at(-1);
		if (group && prior?.[0]?.parallel?.trim() === group) prior.push(step);
		else stages.push([step]);
	}
	return stages;
}

function retrySpan(steps: readonly WorkflowStep[], step: WorkflowStep): WorkflowStep[] {
	const target = steps.findIndex(({ id }) => id === step.onFail?.goTo);
	if (target < 0) return [];
	const source = steps.findIndex(({ id }) => id === step.id);
	// Preserve both the direction and the steps covered by the retry, including
	// the forward problem-check repair case.
	return steps.slice(Math.min(source, target), Math.max(source, target) + 1);
}

function parallelServerConflict(stage: readonly WorkflowStep[], defaultServer?: string): WorkflowStep | undefined {
	const servers = new Set<string | undefined>();
	for (const step of stage) {
		if (step.type !== "agent" || step.enabled === false) continue;
		const server = step.server ?? defaultServer;
		if (servers.has(server)) return step;
		servers.add(server);
	}
}

/** Sequence moves the target stage to immediately after the source stage.
 * Parallel combines adjacent stages into a single concurrent stage.
 */
export function connectWorkflowSteps(
	workflow: Workflow,
	fromId: string,
	toId: string,
	mode: "sequence" | "parallel" = "sequence",
	defaultServer?: string,
): ConnectionResult {
	if (fromId === toId) return { ok: false, error: "Choose two different steps." };
	if (new Set(workflow.steps.map(({ id }) => id)).size !== workflow.steps.length) {
		return { ok: false, error: "Use unique step IDs before connecting steps." };
	}
	const stages = executionStages(workflow.steps);
	const source = stages.find((stage) => stage.some(({ id }) => id === fromId));
	const target = stages.find((stage) => stage.some(({ id }) => id === toId));
	if (!source || !target) return { ok: false, error: "One of these steps is no longer in the workflow." };
	if (source === target) {
		return mode === "parallel"
			? { ok: true, workflow }
			: { ok: false, error: "These steps share a parallel group. Change the group before putting them in sequence." };
	}
	const sourceIndex = stages.indexOf(source);
	const targetIndex = stages.indexOf(target);
	const routes = workflow.steps.filter((step) => step.onFail);
	const mergeIndex = Math.min(sourceIndex, targetIndex);
	if (mode === "parallel") {
		if (Math.abs(sourceIndex - targetIndex) !== 1) {
			return { ok: false, error: "Put the steps next to each other before running them in parallel." };
		}
		const members = [...stages[mergeIndex]!, ...stages[mergeIndex + 1]!];
		const touched = new Set(members);
		if (members.some((step) => ("afterFailure" in step && step.afterFailure === true) || step.onFail)
			|| routes.some((step) => retrySpan(workflow.steps, step).some((item) => touched.has(item)))) {
			return { ok: false, error: "This parallel group would change an existing failure route." };
		}
		if (parallelServerConflict(members, defaultServer)) {
			return { ok: false, error: "Assign these agent steps to different model servers before running them in parallel." };
		}
		let number = 1;
		const existing = new Set(workflow.steps.map((step) => step.parallel?.trim()));
		while (existing.has(`parallel-${number}`)) number++;
		const group = `parallel-${number}`;
		stages.splice(mergeIndex, 2, members.map((step) => ({ ...step, parallel: group })));
	} else {
		if (sourceIndex + 1 === targetIndex) return { ok: true, workflow };
		stages.splice(targetIndex, 1);
		stages.splice(stages.indexOf(source) + 1, 0, target);
	}

	const steps = stages.flat();
	if (executionStages(steps).length !== stages.length) {
		return { ok: false, error: "This order would join existing parallel groups. Give them distinct names first." };
	}
	if (mode === "sequence") {
		for (const route of routes) {
			const previous = retrySpan(workflow.steps, route);
			const next = retrySpan(steps, route);
			if (previous.length !== next.length || previous.some((step, index) => step !== next[index])) {
				return { ok: false, error: `This order would change the failure route from “${route.name}”.` };
			}
			// A disabled retry target advances to the next enabled step. Guard that
			// effective destination even when it falls outside the route span.
			const destination = (order: WorkflowStep[]) => {
				const index = order.findIndex(({ id }) => id === route.onFail?.goTo);
				return index < 0 ? undefined : order.slice(index).find((step) => step.enabled !== false);
			};
			if (destination(workflow.steps) !== destination(steps)) {
				return { ok: false, error: `This order would change where “${route.name}” goes on failure.` };
			}
		}
	}
	return { ok: true, workflow: { ...workflow, steps } };
}

function substituteVars(text: string, vars: Record<string, string>): string {
	return text.replace(/\{([^{}]+)\}/g, (match, key: string) => Object.hasOwn(vars, key) ? vars[key]! : match);
}

function findMissingVars(text: string, vars: Record<string, string>): string[] {
	const missing: string[] = [];
	for (const match of text.matchAll(/\{([A-Za-z_][\w.-]*)\}/g)) {
		const key = match[1]!;
		if (!Object.hasOwn(vars, key) && !missing.includes(key)) missing.push(key);
	}
	return missing;
}

function commandOutputTarget(parts: readonly string[], vars: Record<string, string>): string | undefined {
	const resolved = parts.map((p) => substituteVars(p, vars));
	const idx = resolved.indexOf("-o");
	return idx >= 0 && resolved[idx + 1] ? resolved[idx + 1] : undefined;
}

const ARTIFACT_EXTENSIONS: Partial<Record<ArtifactKind, readonly string[]>> = {
	hdl_source: [".sv", ".v", ".vhdl", ".vhd", ".svh", ".vh"],
	hdl_testbench: [".sv", ".v", ".vhdl", ".vhd"],
	csv: [".csv"],
	sim_log: [".log", ".txt", ".vcd"],
	report: [".rpt", ".txt", ".json", ".md"],
};

function matchesArtifactKind(kind: ArtifactKind, filePath: string): boolean {
	const allowed = ARTIFACT_EXTENSIONS[kind];
	if (!allowed || /\{[^{}]+\}/.test(filePath)) return true;
	const lower = filePath.toLowerCase();
	return allowed.some((ext) => lower.endsWith(ext));
}

function stepWriteTargets(step: WorkflowStep, vars: Record<string, string>): string[] {
	const targets: string[] = [];
	if (step.type === "raw" && step.file?.trim()) targets.push(substituteVars(step.file.trim(), vars));
	if (step.type === "command" && step.command?.length) {
		const out = commandOutputTarget(step.command, vars);
		if (out) targets.push(out);
	}
	for (const output of step.outputs ?? []) {
		if (output.path?.trim()) targets.push(substituteVars(output.path.trim(), vars));
	}
	for (const input of step.inputs ?? []) {
		if (input.stageAs?.trim()) targets.push(substituteVars(input.stageAs.trim(), vars));
	}
	return targets;
}

/** Editor checks for sequence, parallel groups, and selected run resources. */
export function preflightWorkflowGraph(
	workflow: Workflow,
	options: WorkflowGraphOptions = {},
): { issues: WorkflowGraphIssue[]; canRun: boolean } {
	const issues: WorkflowGraphIssue[] = [];
	const add = (message: string, stepId?: string, severity: WorkflowGraphIssue["severity"] = "error") => {
		issues.push({ severity, message, stepId });
	};
	const { steps } = workflow;
	const servers = options.serverIds && new Set(options.serverIds);
	const commands = options.projectCommandNames && new Set(options.projectCommandNames);
	const agents = options.agentIds && new Set(options.agentIds);
	const files = options.existingFiles && new Set(options.existingFiles);
	const vars: Record<string, string> = { ...workflow.vars, task: options.task ?? workflow.task };
	const seen = new Set<string>();
	if (steps.every((step) => step.enabled === false)) add("Add an enabled step before running this workflow.");

	for (const [index, step] of steps.entries()) {
		const name = step.name.trim() || step.id;
		if (seen.has(step.id)) add(`Step ID “${step.id}” is used more than once.`, step.id);
		seen.add(step.id);
		if (step.parallel !== undefined && !step.parallel.trim()) add(`Enter a parallel group name for “${name}” or clear its group.`, step.id);
		if (step.onFail) {
			const target = steps.findIndex(({ id }) => id === step.onFail?.goTo);
			const repair = step.type === "command" && !step.projectCommand && step.command?.length === 1
				&& step.command[0] === "problem-check" && !step.parallel
				&& target === index + 1 && steps[target]?.type === "agent" && !steps[target]?.parallel;
			if (target < 0 || (target > index && !repair) || step.type === "judge") {
				add(`Check the failure destination for “${name}”.`, step.id);
			}
			if (!Number.isInteger(step.onFail.maxRounds) || step.onFail.maxRounds < 1) {
				add(`Set at least one round for the failure route from “${name}”.`, step.id);
			}
		}
		if ("afterFailure" in step && step.afterFailure === true && (step.once || !steps.slice(index + 1).some((later) => later.onFail?.goTo === step.id))) {
			add(`“${name}” needs a later failure route back to it and cannot run only once.`, step.id);
		}
		if (step.type === "agent" || step.type === "judge" || step.type === "raw") {
			if (step.server !== undefined && (!step.server.trim() || (servers && !servers.has(step.server)))) {
				add(`Choose an available model server for “${name}”.`, step.id);
			}
			if (step.type === "agent") {
				if (!step.agent.trim()) add(`Choose an agent for “${name}”.`, step.id);
				else if (agents && !agents.has(step.agent)) add(`“${name}” references a missing agent “${step.agent}”.`, step.id);
				if (!step.task.trim()) add(`Enter a task for “${name}”.`, step.id);
				for (const server of step.escalate ?? []) {
					if (!server.trim() || (servers && !servers.has(server))) {
						add(`“${name}” uses an unavailable fallback server “${server}”.`, step.id);
					}
				}
			}
		}
		if (step.type === "command") {
			const inline = Boolean(step.command?.[0]?.trim());
			const project = step.projectCommand?.trim();
			if (inline === Boolean(project)) add(`Choose either an inline command or a project command for “${name}”.`, step.id);
			if (commands && project && step.enabled !== false) {
				const command = substituteVars(project, vars).trim();
				if (!commands.has(command)) add(`“${name}” references a missing project command “${command}”.`, step.id);
			}
			for (const key of findMissingVars([project ?? "", ...(step.command ?? [])].join(" "), vars)) {
				add(`“${name}” uses undefined variable {${key}}.`, step.id);
			}
		}
		if (step.type === "agent") {
			for (const key of findMissingVars(step.task, vars)) {
				add(`“${name}” uses undefined variable {${key}}.`, step.id);
			}
		}
		if (step.type === "csv_plot") {
			if (!step.path?.trim()) add(`Enter a CSV path for “${name}”.`, step.id);
			else {
				const resolved = substituteVars(step.path.trim(), vars);
				if (!resolved.toLowerCase().endsWith(".csv") && !/\{[^{}]+\}/.test(resolved)) {
					add(`“${name}” expects a .csv file, got “${resolved}”.`, step.id);
				}
			}
		}
		if (step.type === "research") {
			if (!step.query.trim()) add(`Enter a research query for “${name}”.`, step.id);
			for (const key of findMissingVars(step.query, vars)) {
				add(`“${name}” uses undefined variable {${key}}.`, step.id);
			}
		}
		for (const dep of step.dependsOn ?? []) {
			if (dep === step.id) add(`“${name}” cannot depend on itself.`, step.id);
			else if (!steps.some((s) => s.id === dep)) add(`“${name}” depends on missing step “${dep}”.`, step.id);
		}
	}

	// Detect cycles in explicit dependsOn graph.
	const depMap = new Map(steps.map((s) => [s.id, s.dependsOn ?? []]));
	const visiting = new Set<string>();
	const visited = new Set<string>();
	const hasCycle = (id: string): boolean => {
		if (visiting.has(id)) return true;
		if (visited.has(id)) return false;
		visiting.add(id);
		for (const dep of depMap.get(id) ?? []) {
			if (depMap.has(dep) && hasCycle(dep)) return true;
		}
		visiting.delete(id);
		visited.add(id);
		return false;
	};
	for (const step of steps) {
		if (hasCycle(step.id)) {
			add(`Dependency cycle detected involving “${step.name.trim() || step.id}”.`, step.id);
			break;
		}
	}

	// Track compiled outputs and declared artifact ports across stages.
	const producedOutputs = new Set<string>();
	const producedPorts = new Map<string, { stepId: string; port: ArtifactPort; resolvedPath?: string }>();
	for (const stage of executionStages(steps)) {
		const active = stage.filter((step) => step.enabled !== false);
		const first = stage[0]!;
		const group = first.parallel?.trim();
		if (group) {
			const conflict = parallelServerConflict(stage, options.defaultServer);
			if (conflict) add(`Assign different model servers to the agent steps in parallel group “${group}”.`, conflict.id);
			if (active.length === 1) {
				add(`Only one enabled step is in parallel group “${group}”.`, first.id, "warning");
			}
			const writers = new Map<string, string>();
			for (const step of active) {
				for (const target of stepWriteTargets(step, vars)) {
					const prior = writers.get(target);
					if (prior) add(`Parallel group “${group}” has concurrent steps targeting “${target}”.`, step.id);
					else writers.set(target, step.id);
				}
			}
		}
		for (const step of active) {
			const stepName = step.name.trim() || step.id;
			for (const input of step.inputs ?? []) {
				const resolved = input.path?.trim() ? substituteVars(input.path.trim(), vars) : undefined;
				const upstream = producedPorts.get(input.name);
				if (upstream && upstream.port.kind !== input.kind) {
					add(`“${stepName}” input “${input.name}” expects ${input.kind}, but “${upstream.stepId}” produces ${upstream.port.kind}.`, step.id);
				} else if (!resolved && !upstream && input.required !== false) {
					add(`“${stepName}” input “${input.name}” has no bound path or upstream output.`, step.id);
				}
				const effectivePath = resolved ?? upstream?.resolvedPath;
				if (effectivePath) {
					if (files && !upstream && !files.has(effectivePath)) {
						add(`“${stepName}” input “${input.name}” points to missing file “${effectivePath}” — rebind for this folder.`, step.id, "warning");
					}
					if (!matchesArtifactKind(input.kind, effectivePath)) {
						add(`“${stepName}” input “${input.name}” (${input.kind}) does not match file “${effectivePath}”.`, step.id);
					}
					const iface = options.moduleInterfaces?.[effectivePath];
					if (iface) {
						if (input.expectedModule && iface.moduleName && iface.moduleName !== input.expectedModule) {
							add(`“${stepName}” expects module “${input.expectedModule}” in “${effectivePath}”, found “${iface.moduleName}”.`, step.id);
						}
						const missingPorts = (input.expectedPorts ?? []).filter((p) => !(iface.ports ?? []).includes(p));
						if (missingPorts.length > 0) {
							add(`“${stepName}” expects ports [${missingPorts.join(", ")}] in “${effectivePath}”.`, step.id);
						}
					}
					if (options.artifacts && upstream?.resolvedPath) {
						const upTime = options.artifacts[upstream.resolvedPath]?.mtimeMs;
						const downTime = options.artifacts[effectivePath]?.mtimeMs;
						if (upTime !== undefined && downTime !== undefined && upTime > downTime) {
							add(`“${stepName}” artifact “${effectivePath}” is stale relative to “${upstream.resolvedPath}”.`, step.id, "warning");
						}
					}
				}
			}
			for (const output of step.outputs ?? []) {
				const resolved = output.path?.trim() ? substituteVars(output.path.trim(), vars) : undefined;
				if (resolved && !matchesArtifactKind(output.kind, resolved)) {
					add(`“${stepName}” output “${output.name}” (${output.kind}) does not match file “${resolved}”.`, step.id);
				}
			}
			if (step.type === "command" && step.command?.length) {
				const resolved = step.command.map((p) => substituteVars(p, vars));
				if (resolved[0] === "vvp" && resolved[1] && !producedOutputs.has(resolved[1])) {
					add(`“${stepName}” simulates “${resolved[1]}” before an earlier compile step produces it.`, step.id, "warning");
				}
			}
		}
		for (const step of active) {
			for (const target of stepWriteTargets(step, vars)) producedOutputs.add(target);
			for (const output of step.outputs ?? []) {
				const resolvedPath = output.path?.trim() ? substituteVars(output.path.trim(), vars) : undefined;
				producedPorts.set(output.name, { stepId: step.id, port: output, resolvedPath });
			}
		}
	}
	return { issues, canRun: !issues.some(({ severity }) => severity === "error") };
}
