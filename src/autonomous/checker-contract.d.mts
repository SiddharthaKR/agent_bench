export const END_MARKER: string;
export interface CheckerContractRules { requirements: string[]; minChecks?: number; minCycles?: number; minPerRequirement?: number }
export interface OutputVerdict {
	ok: boolean; problems: string[];
	perRequirement: Record<string, { pass: number; fail: number; evals: number }>;
	checks: number; fails: number; cycles: number; failLines: string[];
}
export function stripComments(source: string): string;
export function staticGuards(source: string, contract: Pick<CheckerContractRules, "requirements">): string[];
export function designGuards(sources: string[], cwd: string, tools?: { iverilog: string; vvp: string }): string[];
export function evaluateOutput(output: string, contract: CheckerContractRules, run?: { timedOut?: boolean; timeoutSec?: number; exitCode?: number }): OutputVerdict;
export function resolveIcarus(env?: Record<string, string | undefined>): { iverilog: string; vvp: string };
export function runBench(options: { bench: string; top: string; sources: string[]; cwd: string; timeoutSec?: number; tools?: { iverilog: string; vvp: string } }): { compiled: boolean; output: string; exitCode: number; timedOut: boolean; timeoutSec?: number };
