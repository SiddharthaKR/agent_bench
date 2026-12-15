import { validatePlan, validatePlanShape, type DesignPlan, type PlanContextInput, type PlanIssue } from "./plan.ts";

/** Staged plan authoring (A4.1): the plan is written as three sections, each checked by the unchanged validator. */
export type SectionName = "contracts" | "connections" | "mappings";
export type Section = Record<string, unknown>;

export const SECTION_ORDER: SectionName[] = ["contracts", "connections", "mappings"];
export const SECTION_KEYS: Record<SectionName, string[]> = {
	contracts: ["top", "modules", "vendor", "domains", "crossings"],
	connections: ["instances", "connections", "sources"],
	mappings: ["traceability"],
};

const EMPTY: Record<string, unknown> = {
	modules: [], vendor: [], instances: [], connections: [], domains: [], crossings: [], traceability: [],
	sources: { synthesis: [], simulation: [] },
};

/**
 * Which section owns a validator diagnostic, by rule code (and by path where a code spans sections):
 *   contracts:   duplicate_module top_role duplicate_domain domain_source duplicate_port domain_unknown clock_domain
 *                crossing_invalid reset_inconsistent reset_mismatch top_port_mismatch top_pin_mismatch core_port_mismatch
 *                ownership_conflict budget_invalid budget_exceeded dependency_cycle bad_path (module files);
 *                unresolved_module / unknown_requirement / unplanned_crossing when the path is top or modules.*
 *   connections: duplicate_instance bad_endpoint width_conflict no_driver multiple_drivers sim_only_in_synthesis
 *                source_unknown source_set_incomplete bad_path budget_exceeded dependency_cycle;
 *                unresolved_module at instances.*; unplanned_crossing at connections[i]
 *   mappings:    duplicate_trace stale_trace untraced_requirement acceptance_not_traced;
 *                unknown_requirement / unresolved_module at traceability[i]
 * plan_stale and requirements_not_ready are harness-derived and never charged to the model.
 */
const OWNS: Record<SectionName, (i: PlanIssue) => boolean> = {
	contracts: i => new Set(["duplicate_module", "top_role", "duplicate_domain", "domain_source", "duplicate_port", "domain_unknown", "clock_domain", "crossing_invalid",
		"reset_inconsistent", "reset_mismatch", "top_port_mismatch", "top_pin_mismatch", "core_port_mismatch", "ownership_conflict", "budget_invalid", "budget_exceeded",
		"dependency_cycle", "bad_path"]).has(i.code)
		|| (["unresolved_module", "unknown_requirement", "unplanned_crossing"].includes(i.code) && (i.path === "top" || i.path.startsWith("modules"))),
	connections: i => new Set(["duplicate_instance", "bad_endpoint", "width_conflict", "no_driver", "multiple_drivers", "sim_only_in_synthesis", "source_unknown",
		"source_set_incomplete", "bad_path", "budget_exceeded", "dependency_cycle"]).has(i.code)
		|| (i.code === "unresolved_module" && i.path.startsWith("instances."))
		|| (i.code === "unplanned_crossing" && i.path.startsWith("connections[")),
	mappings: i => new Set(["duplicate_trace", "stale_trace", "untraced_requirement", "acceptance_not_traced"]).has(i.code)
		|| ((i.code === "unknown_requirement" || i.code === "unresolved_module") && i.path.startsWith("traceability[")),
};

const owned = (name: SectionName, path: string) => SECTION_KEYS[name].some(k => path === k || path.startsWith(k + "[") || path.startsWith(k + "."));

/** The harness-held plan for a step: base metadata, accepted sections, the draft's own keys, and empty defaults for the rest. */
export function assemble(base: Record<string, unknown>, accepted: Partial<Record<SectionName, Section>>, name: SectionName, draft: Section): Record<string, unknown> {
	const plan: Record<string, unknown> = { ...base };
	for (const section of SECTION_ORDER) {
		for (const key of SECTION_KEYS[section]) {
			const value = section === name ? draft[key] : accepted[section] ? accepted[section]![key] : EMPTY[key];
			if (value !== undefined) plan[key] = section === name || accepted[section] ? value : structuredClone(value);
		}
	}
	return plan;
}

/** Validator errors that belong to one section, from the unchanged shape check and validatePlan. */
export function checkSection(name: SectionName, plan: Record<string, unknown>, input: PlanContextInput): PlanIssue[] {
	const shape = validatePlanShape(plan).filter(i => owned(name, i.path));
	if (shape.length) return shape;
	return validatePlan(plan as unknown as DesignPlan, input).errors.filter(OWNS[name]);
}

/** Mechanical metadata only: the trace row's content hash comes from the approved requirements. */
export function stampTraceability(section: Section, hashes: Map<string, string>): Section {
	const rows = section.traceability;
	if (!Array.isArray(rows)) return section;
	return { ...section, traceability: rows.map((row: unknown) => {
		if (!row || typeof row !== "object" || Array.isArray(row)) return row;
		const entry = row as Record<string, unknown>;
		return { ...entry, contentHash: hashes.get(String(entry.requirement)) };
	}) };
}
