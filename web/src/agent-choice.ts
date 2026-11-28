/** The agent to use: the saved choice if it still exists, else the plain "general" agent, else the first one. */
export const DEFAULT_AGENT = "general";

export function pickAgent(agents: { id: string }[], saved: string): string {
	if (agents.some((a) => a.id === saved)) return saved;
	return agents.find((a) => a.id === DEFAULT_AGENT)?.id ?? agents[0]?.id ?? "";
}
