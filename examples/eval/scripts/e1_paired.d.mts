export interface Arm { name: string; workflow: string }
export interface ScheduleEntry { arm: string; repeat: number; task: string; position: number; dir: string }
export function discoverTasks(root?: string): string[];
export function parseArms(specs: string[]): Arm[];
export function buildSchedule(tasks: string[], arms: Arm[], repeats: number): ScheduleEntry[];
export function main(argv: string[]): Promise<ScheduleEntry[]>;
