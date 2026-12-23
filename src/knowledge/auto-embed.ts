/**
 * The automatic embedding choice for the knowledge library: while config.local.json holds no choice, the first
 * embedding model found on the configured servers is saved and the documents are embedded. A model the user picks,
 * or turning embedding off, is a saved choice, so it is never replaced.
 */
import { hasKnowledgeEmbeddingChoice, loadConfig, saveKnowledgeEmbedding } from "../config.ts";
import { allServerModels, defaultEmbedding } from "./embed-models.ts";

type FetchFn = typeof fetch;
const RETRY_MS = 60_000;
const lastTry = new Map<string, number>();

/** Picks and saves an embedding model when none is chosen; returns it, or undefined. Asks the servers at most once a minute. */
export async function autoChooseEmbedding(root: string, configLocalPath: string, fetchFn: FetchFn = fetch, now = Date.now()): Promise<{ server: string; model: string } | undefined> {
	if (await hasKnowledgeEmbeddingChoice(configLocalPath)) return undefined;
	if (now - (lastTry.get(configLocalPath) ?? -Infinity) < RETRY_MS) return undefined;
	lastTry.set(configLocalPath, now);
	const config = await loadConfig(root, configLocalPath);
	const found = defaultEmbedding(await allServerModels(config.servers, fetchFn));
	if (!found) return undefined;
	return (await saveKnowledgeEmbedding(configLocalPath, found.server, found.model, true)) ? found : undefined;
}
