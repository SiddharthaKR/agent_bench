import type { WorkflowStep } from "./shared/api.ts";

export function setStepSwitch<T extends WorkflowStep>(step: T, key: "enabled" | (T extends { type: "agent" } ? "ipPins" | "compileAfterEdit" : never), checked: boolean): T {
	const next = { ...step, [key]: false };
	if (checked) delete next[key];
	return next;
}
