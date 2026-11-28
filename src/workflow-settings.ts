import type { WorkflowStep } from "./shared/api.ts";

declare module "./shared/api.ts" {
	interface AgentStep {
		enabled?: boolean;
		ipPins?: boolean;
	}
	interface CommandStep {
		enabled?: boolean;
	}
	interface SpecialStep {
		enabled?: boolean;
	}
}

export function setStepSwitch<T extends WorkflowStep>(step: T, key: "enabled" | (T extends { type: "agent" } ? "ipPins" : never), checked: boolean): T {
	const next = { ...step, [key]: false };
	if (checked) delete next[key];
	return next;
}
