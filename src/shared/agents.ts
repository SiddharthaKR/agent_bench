export interface SkillInfo { name: string; description: string; always: boolean; enabled: boolean; global?: true; }
export type ToolGroup = "built-in" | "research" | "project";
export interface ToolInfo { name: string; summary: string; enabled: boolean; group?: ToolGroup; subgroup?: string; connectorEnabled?: boolean; }
export interface McpServerInfo { name: string; command: string; args: string[]; url?: string; enabled: boolean; use?: string; missing?: boolean; tools?: string[]; envKeys?: string[]; }
export interface McpLibraryInfo { name: string; command: string; args: string[]; url?: string; enabled: boolean; envKeys?: string[]; }
export interface AgentDetail {
	id: string;
	name: string;
	prompt: string;
	tools: ToolInfo[];
	skills: SkillInfo[];
	subagents: { id: string; name: string; enabled: boolean }[];
	mcp: McpServerInfo[];
	maxTurns: number;
	maxSeconds: number | null;
	smallFileLines: number;
	trimContext: boolean;
	ipPins?: boolean;
	compileAfterEdit?: boolean;
	escalate?: string[];
	promptChars: number;
}
export interface AgentUpdate {
	name: string;
	prompt: string;
	tools: string[];
	skills: string[];
	subagents: string[];
	mcp: McpServerInfo[];
	maxTurns: number;
	maxSeconds: number | null;
	smallFileLines: number;
	trimContext: boolean;
	ipPins?: boolean;
	compileAfterEdit?: boolean;
	escalate?: string[];
}
