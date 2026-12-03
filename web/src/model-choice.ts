/**
 * The model the top bar uses for a server: the user's pick for that server when it is loaded, else the
 * model the server's config names when it is loaded, else the first loaded one. Several servers can
 * point at the same LM Studio (one per model family), so the config's model decides, not list order.
 */
export function pickModel(options: {
	chosen?: string;
	configured?: string;
	live: readonly string[];
	/** True once this server's live list came back (an empty list then means nothing is loaded). */
	listed: boolean;
	isLmStudio: boolean;
}): string {
	const { chosen, configured, live, listed, isLmStudio } = options;
	if (chosen && live.includes(chosen)) return chosen;
	if (configured && live.includes(configured)) return configured;
	if (live[0]) return live[0];
	return isLmStudio && listed ? "" : configured ?? "";
}
