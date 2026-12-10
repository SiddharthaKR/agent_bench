export interface Arm { name: string; workflow: string; dir?: string }
export interface ScheduleEntry { arm: string; repeat: number; task: string; position: number; dir: string }
export const PROJECTS: Record<string, string>;
export function discoverTasks(root?: string, project?: string): string[];
export function parseArms(specs: string[]): Arm[];
export function buildSchedule(tasks: string[], arms: Arm[], repeats: number): ScheduleEntry[];
export function projectMode(project: string, root: string): "native" | "staged";
export function stageRecovery(root: string, tasks: string[]): string[];
export function trialArgs(opts: { server: string; seconds: number; out: string; project: string }, entry: { task: string; dir: string }, arm: Arm): string[];
export function main(argv: string[]): Promise<ScheduleEntry[]>;
