import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Workflow, WorkflowStep } from "../src/shared/api.ts";
import { createWorkflowRun, type WorkflowDeps } from "../src/workflow.ts";

let workspace: string;
const goal = {requirements:[{id:"data",text:"Preserve every input sample",checks:["sim"]}]};
beforeEach(async () => {
	workspace = await mkdtemp(join(tmpdir(), "factory-supervisor-"));
	await writeFile(join(workspace,"goal.json"), JSON.stringify(goal));
	await writeFile(join(workspace,"project.json"), JSON.stringify({factory:{servers:["alias","backup"]}}));
});
afterEach(() => rm(workspace, {recursive:true, force:true}));
const worker: WorkflowStep = {id:"fix", type:"agent", name:"Fix", agent:"fpga", task:"fix counter", takeover:"default"};
const check: WorkflowStep = {id:"sim", type:"command", name:"Simulate", command:["sim"]};
function create(steps: WorkflowStep[], runAgent: WorkflowDeps["runAgent"]) {
	const workflow: Workflow = {id:"factory",name:"Factory",task:"test",vars:{},factory:{version:1,mode:"yolo",goal:"goal.json"},steps};
	return createWorkflowRun("test",workflow,"test",{workspace,factoryCandidate:true,knownServers:["primary","alias","backup"],defaultServer:"primary",serverEndpoints:{primary:"one",alias:"one/",backup:"two"},runAgent,exec:async()=>({code:0,stdout:"passed",stderr:"",timedOut:false,notFound:false})});
}
async function finish(run: ReturnType<typeof create>) {
	run.start();
	await vi.waitFor(() => expect(["done","failed"]).toContain(run.state.status),{timeout:5000});
	return run.state;
}
it("takes over after a failed focused retry, isolates diagnosis, and requires command evidence", async () => {
	const calls: string[] = [];
	const run = create([worker,check],async (step) => {
		calls.push(step.server!);
		if (step.agent === "verifier") expect(step.tools).toEqual(["read_file"]);
		return {ok:step.server === "backup",text:"test failure",server:step.server,model:step.server === "backup" ? "B" : "A"};
	});
	const result = await finish(run);
	expect(result.status).toBe("done");
	expect(calls.map(server => server ?? "primary")).toEqual(["primary","primary","primary","backup","backup"]);
	expect(result.factory?.attempts.map(a=>a.strategy)).toEqual(["initial","focused retry","fresh replica","independent diagnosis","alternate model"]);
	expect(result.verifiedCandidate?.checkStepIds).toEqual(["sim"]);
});
it("invalidates a passing gate when a later step edits candidate source", async () => {
	const run = create([check,worker],async()=>{await writeFile(join(workspace,"counter.sv"),"new implementation"); return {ok:true,text:"written"};});
	const result = await finish(run);
	expect(result.status).toBe("failed");
	expect(result.verifiedCandidate).toBeUndefined();
	expect(result.log.join(" ")).toContain("fresh passing evidence for: sim");
});
it("refuses a silently weakened protected goal", async () => {
	const run = create([worker,check],async()=>{await writeFile(join(workspace,"goal.json"),JSON.stringify({...goal, altered:true})); return {ok:true,text:"changed"};});
	const result = await finish(run);
	expect(result.status).toBe("failed");
	expect(result.log.join(" ")).toContain("protected factory goal changed");
});
