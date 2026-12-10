export const FACT_CHECKS: string[];
export interface FactVerdict { ok: boolean; problems: string[]; notes: string[] }
export interface Tools { iverilog: string; vvp: string }
export interface DividerContract {
	schema: 1; check: "divider_rate"; top: string; sources: string[];
	rates: { name: string; clock: string; clockPeriodNs: number; expectedSeconds: number; tolerance: number; instance: string; parameter: string; plannedDivider?: number }[];
}
export interface ResetContract {
	schema: 1; check: "reset_synchronizer"; top: string; sources: string[]; clockPorts: string[];
	resets: { name: string; port: string; polarity: "high" | "low"; stages: number; observe: string; obsActive: "high" | "low" }[];
}
export type FactContract = DividerContract | ResetContract;
export function checkDividerRate(contract: DividerContract, options?: { cwd?: string; tools?: Tools }): FactVerdict;
export function checkResetSynchronizer(contract: ResetContract, options?: { cwd?: string; tools?: Tools }): FactVerdict;
export function runFactCheck(contract: FactContract, options?: { cwd?: string; tools?: Tools }): FactVerdict;
