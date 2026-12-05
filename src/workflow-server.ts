import type { ServerConfig } from "./model.ts";
import type { AgentStep } from "./shared/api.ts";

export function resolveWorkflowServer(
	step: Pick<AgentStep, "server" | "model" | "temperature" | "extra"> | undefined,
	defaultId: string,
	defaultServer: ServerConfig,
	servers: Readonly<Record<string, ServerConfig>>,
) {
	const id = step?.server ?? defaultId;
	const base = step?.server ? servers[id] : defaultServer;
	if (!base) throw new Error(`No model server named "${id}" in config.json.`);
	const server = {
		...base,
		model: step?.model ?? base.model,
		temperature: step?.temperature ?? base.temperature,
		extra: { ...base.extra, ...step?.extra },
	};
	return { id, server };
}
