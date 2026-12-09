import type { ServerConfig } from "./model.ts";
import type { AgentStep, WorkflowFactory } from "./shared/api.ts";

export function resolveWorkflowServer(
	step: Pick<AgentStep, "server" | "model" | "temperature" | "extra"> | undefined,
	defaultId: string,
	defaultServer: ServerConfig,
	servers: Readonly<Record<string, ServerConfig>>,
	factory?: Pick<WorkflowFactory, "think" | "timeScale">,
) {
	const id = step?.server ?? defaultId;
	const base = step?.server ? servers[id] : defaultServer;
	if (!base) throw new Error(`No model server named "${id}" in config.json.`);
	const server = {
		...base,
		// A factory workflow's own model settings replace the server profile's.
		...(factory?.think === false ? { think: false } : {}),
		...(factory?.timeScale !== undefined ? { timeScale: factory.timeScale } : {}),
		model: step?.model ?? base.model,
		temperature: step?.temperature ?? base.temperature,
		extra: { ...base.extra, ...step?.extra },
	};
	return { id, server };
}
