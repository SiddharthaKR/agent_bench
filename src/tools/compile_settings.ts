declare module "../shared/agents.ts" {
	interface AgentDetail {
		compileAfterEdit?: boolean;
	}
	interface AgentUpdate {
		compileAfterEdit?: boolean;
	}
}

export function compileAfterEditEnabled(id: string, enabled?: boolean): boolean {
	return enabled ?? id === "fpga";
}
