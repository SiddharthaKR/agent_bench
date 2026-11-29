import type { ServerConfig } from "./model.ts";

export const ESCALATE_AFTER_FAILS = 2;

/** Built-in check tools used for eval firstTryPass and escalation. */
export const BASE_CHECK_TOOL_RE = /^(?:compile|run_sim|check|judge|lint|sim)$/i;
const EXTRA_CHECK_TOOL_RE = /^(?:timing|synth|vivado.*|xelab|xvlog|xvhdl|xsim|vitis.*)$/i;

export function isCheckTool(name: string, projectToolNames?: ReadonlySet<string>): boolean {
	return BASE_CHECK_TOOL_RE.test(name) || EXTRA_CHECK_TOOL_RE.test(name) || Boolean(projectToolNames?.has(name));
}

export async function checkServerReachable(
	server: ServerConfig,
	fetchFn: typeof fetch = fetch,
	signal?: AbortSignal,
): Promise<{ ok: true } | { ok: false; reason: string }> {
	const timeout = AbortSignal.timeout(3000);
	const combinedSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
	try {
		const response = await fetchFn(`${server.baseUrl.replace(/\/+$/, "")}/models`, {
			method: "GET",
			headers: server.apiKey ? { authorization: `Bearer ${server.apiKey}` } : undefined,
			signal: combinedSignal,
		});
		if (!response.ok) return { ok: false, reason: `HTTP ${response.status}` };
		const body = (await response.json()) as {
			data?: { id?: string }[];
			models?: { id?: string; name?: string; model?: string }[];
		};
		const listed = Array.isArray(body.data)
			? body.data.some((entry) => entry?.id === server.model)
			: Array.isArray(body.models)
				? body.models.some((entry) => entry?.id === server.model || entry?.name === server.model || entry?.model === server.model)
				: false;
		if (!listed) return { ok: false, reason: `model ${server.model} not loaded` };
		return { ok: true };
	} catch {
		return { ok: false, reason: "unreachable" };
	}
}

export type EscalationOutcome =
	| { moved: false }
	| {
			moved: true;
			fromServer: string;
			fromModel: string;
			toServer: string;
			toModel: string;
			server: ServerConfig;
			message: string;
	  };

export interface EscalationTrackerOptions {
	enabled: boolean;
	candidates: readonly string[];
	servers: Record<string, ServerConfig>;
	currentServerName: string;
	currentServer: ServerConfig;
	projectToolNames?: ReadonlySet<string>;
	fetchFn?: typeof fetch;
	onLog?: (line: string) => void;
}

export class EscalationTracker {
	private failedChecks = 0;
	private done = false;
	private readonly options: EscalationTrackerOptions;

	constructor(options: EscalationTrackerOptions) {
		this.options = options;
	}

	async noteToolResult(toolName: string, ok: boolean, signal?: AbortSignal): Promise<EscalationOutcome> {
		if (!this.options.enabled || this.done || this.options.candidates.length === 0) return { moved: false };
		if (ok || !isCheckTool(toolName, this.options.projectToolNames)) return { moved: false };

		this.failedChecks++;
		if (this.failedChecks < ESCALATE_AFTER_FAILS) return { moved: false };

		this.done = true;
		for (const name of this.options.candidates) {
			if (name === this.options.currentServerName) continue;
			const candidate = this.options.servers[name];
			if (!candidate) {
				this.options.onLog?.(`Escalate: skipped ${name} (unknown server).`);
				continue;
			}
			const check = await checkServerReachable(candidate, this.options.fetchFn, signal);
			if (!check.ok) {
				this.options.onLog?.(`Escalate: skipped ${name} (${check.reason}).`);
				continue;
			}
			return {
				moved: true,
				fromServer: this.options.currentServerName,
				fromModel: this.options.currentServer.model,
				toServer: name,
				toModel: candidate.model,
				server: candidate,
				message: `Moved to ${name} (${candidate.model}) after ${ESCALATE_AFTER_FAILS} failed checks`,
			};
		}
		return { moved: false };
	}
}

export function createEscalationTracker(options: EscalationTrackerOptions): EscalationTracker {
	return new EscalationTracker(options);
}
