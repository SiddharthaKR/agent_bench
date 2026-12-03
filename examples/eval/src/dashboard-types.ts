export type EvalSuiteId = "performance" | "verilog-eval" | "rtllm" | "cvdp" | "project";
export interface EvalSuiteInfo {
	id: EvalSuiteId;
	name: string;
	description: string;
	ready: boolean;
	issues: string[];
	tasks: { id: string; name: string; set?: string }[];
}
export interface EvalCatalog { suites: EvalSuiteInfo[]; ross?: { ready: boolean; issue?: string } }
export interface EvalJobRequest {
	suite: Exclude<EvalSuiteId, "verilog-eval">;
	server: string;
	/** Exact live model chosen from this server endpoint. */
	model?: string;
	servers?: string[];
	mode: "raw" | "harness" | "cheap" | "opencode";
	workflow?: string;
	ross?: boolean;
	repeats?: number;
	limit?: number;
	seconds?: number;
	task?: string;
	root?: string;
	dataset?: string;
	pyrplSource?: string;
	zcu208Source?: string;
}
export interface EvalJob {
	id: string;
	request: EvalJobRequest;
	status: "running" | "done" | "failed" | "stopped" | "interrupted";
	startedAt: string;
	endedAt?: string;
	exitCode?: number | null;
	output: string;
	artifactFolder: string;
	performance?: import("./performance.ts").PerformanceRow[];
}
