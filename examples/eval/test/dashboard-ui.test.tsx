import { afterEach, expect, it, vi } from "vitest";
import { canStartEvalRun, dashboardApi, modesForSuite, scopeJobRequest, suiteLabels } from "../web/dashboard-api.ts";

afterEach(() => vi.unstubAllGlobals());

it("exposes all evaluation tabs including Results", () => {
	expect(Object.values(suiteLabels)).toEqual(["Model and hardware", "Model quality", "RTLLM", "CVDP", "Project tasks"]);
});

it("limits cheap and opencode modes to project tasks", () => {
	expect(modesForSuite("project")).toEqual(["raw", "harness", "cheap", "opencode"]);
	expect(modesForSuite("rtllm")).not.toContain("cheap");
	expect(modesForSuite("rtllm")).not.toContain("opencode");
	expect(modesForSuite("cvdp")).not.toContain("cheap");
	expect(modesForSuite("cvdp")).not.toContain("opencode");
});

it("scopes optional job fields including workflow and ross to the matching suite and mode", () => {
	const request = scopeJobRequest({ suite: "rtllm", server: "local", mode: "cheap", workflow: "my-flow", ross: true, task: "stale", dataset: "stale", pyrplSource: "stale", root: "bench", repeats: 2 });
	expect(request).toEqual({ suite: "rtllm", server: "local", mode: "raw", root: "bench", repeats: 2 });
	expect(scopeJobRequest({ suite: "project", server: "local", mode: "harness", workflow: "my-flow", ross: true })).toEqual({ suite: "project", server: "local", mode: "harness", workflow: "my-flow" });
	expect(scopeJobRequest({ suite: "project", server: "local", mode: "opencode", workflow: "my-flow", ross: true })).toEqual({ suite: "project", server: "local", mode: "opencode", ross: true });
	expect(scopeJobRequest({ suite: "project", server: "local", mode: "opencode", ross: false })).toEqual({ suite: "project", server: "local", mode: "opencode" });
});

it("keeps supported RTLLM repeats and strips unsupported CVDP options", () => {
	expect(scopeJobRequest({ suite: "rtllm", server: "local", mode: "raw", repeats: 3, limit: 2, seconds: 30 }).repeats).toBe(3);
	expect(scopeJobRequest({ suite: "cvdp", server: "local", mode: "raw", repeats: 3, limit: 2, seconds: 30 })).toEqual({ suite: "cvdp", server: "local", mode: "raw", limit: 2 });
});

it("requires a configured server and ready, idle suite before enabling Run", () => {
	expect(canStartEvalRun("", true, false, false, false)).toBe(false);
	expect(canStartEvalRun("local", true, false, false, false)).toBe(true);
	expect(canStartEvalRun("local", true, true, false, false)).toBe(false);
});

it("refreshes readiness using the selected benchmark and source paths", async () => {
	const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ suites: [] }) });
	vi.stubGlobal("fetch", fetchMock);
	await dashboardApi.catalog({ rtllmRoot: "", cvdpRoot: "D:/cvdp", pyrplSource: "", zcu208Source: "", cvdpDataset: "D:/data.jsonl", cvdpMode: "harness" });
	expect(fetchMock).toHaveBeenCalledWith("/api/evals/catalog?cvdpRoot=D%3A%2Fcvdp&cvdpDataset=D%3A%2Fdata.jsonl&cvdpMode=harness", expect.objectContaining({ method: "GET" }));
});

it("posts an explicitly requested bounded smoke run", async () => {
	const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ id: "job-1" }) });
	vi.stubGlobal("fetch", fetchMock);
	await dashboardApi.start({ suite: "rtllm", server: "local", mode: "raw", limit: 1, repeats: 1 });
	expect(fetchMock).toHaveBeenCalledWith("/api/evals/runs", expect.objectContaining({ method: "POST", body: JSON.stringify({ suite: "rtllm", server: "local", mode: "raw", limit: 1, repeats: 1 }) }));
});
