import type { AgentDetail, AgentUpdate } from "../../shared/agents.ts";

export type IpAgentDetail = AgentDetail & { ipPins?: boolean };
export type IpAgentUpdate = AgentUpdate & { ipPins?: boolean };

export function ipPinsEnabled(id: string, enabled?: boolean): boolean {
	return enabled ?? id === "fpga";
}
