import { agentName, t, uiLanguage, type UiLanguage } from "./i18n.ts";

/** The agent to use: the saved choice if it still exists, else the plain "general" agent, else the first one. */
export const DEFAULT_AGENT = "general";

/**
 * REL3-F: FPGA Factory in the Work agent dropdown. It is not an agent folder: the "+" keeps it from matching any
 * agent id. Sessions use the real fpga agent with the factory flag.
 */
export const FACTORY_CHOICE = "fpga+factory";
const FACTORY_AGENT = "fpga";

export function pickAgent(agents: { id: string }[], saved: string): string {
	// A saved Factory choice stays selected even when it cannot run, so a task is never sent to an editing session instead.
	if (saved === FACTORY_CHOICE || agents.some((a) => a.id === saved)) return saved;
	return agents.find((a) => a.id === DEFAULT_AGENT)?.id ?? agents[0]?.id ?? "";
}

function factoryAvailable(agents: { id: string; tools?: string[] }[]): boolean {
	return Boolean(agents.find((a) => a.id === FACTORY_AGENT)?.tools?.includes("run_workflow"));
}

/** The Work dropdown entries: every agent, then FPGA Factory when it can run (or, disabled, when it is the saved choice). */
export function workChoices(agents: { id: string; name: string; tools?: string[] }[], selected: string, language: UiLanguage = uiLanguage) {
	const choices = agents.map((a) => ({ value: a.id, label: agentName(a, language), disabled: false }));
	const available = factoryAvailable(agents);
	if (available || selected === FACTORY_CHOICE) {
		choices.push({ value: FACTORY_CHOICE, label: t(available ? "FPGA Factory" : "FPGA Factory (unavailable)", language), disabled: !available });
	}
	return choices;
}

/** What a new session is created with for a dropdown choice. */
export function sessionChoice(choice: string): { agent: string; factory?: true } {
	return choice === FACTORY_CHOICE ? { agent: FACTORY_AGENT, factory: true } : { agent: choice };
}

/** What a saved session actually is, for Work's session note: FPGA Factory or its agent id. */
export function sessionIdentity(info: { agent: string; factory?: boolean }, language: UiLanguage = uiLanguage): string {
	return info.factory ? t("FPGA Factory", language) : info.agent;
}
