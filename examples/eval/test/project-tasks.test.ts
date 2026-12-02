import { it, expect } from "vitest";
import { chmod, mkdtemp, mkdir, writeFile, readdir, readFile, access } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";

async function fixture(kind = "script") {
	const root = await mkdtemp(path.join(tmpdir(), "project-task-"));
	const taskDir = path.join(root, "task");
	const source = path.join(root,"source");
	await mkdir(path.join(taskDir,"check"),{recursive:true});
	await mkdir(source);
	await writeFile(path.join(source,"a.v"),"start");
	await writeFile(path.join(source,"extra"),"private");
	await writeFile(path.join(taskDir,"task.md"),"Edit a.v");
	await writeFile(path.join(taskDir,"task.json"),JSON.stringify({project:"pyrpl",files:["a.v"],seconds:30,check:{kind,file:"test.mjs"}}));
	await writeFile(path.join(taskDir,"check/test.mjs"),'console.log("PASS")');
	return { taskDir, source, folder:path.join(root,"run") };
}
it("rejects escaping paths and invalid budgets or checks",async () => {
	const {validateTask} = await import("../src/project-tasks.ts");
	const base = {project:"pyrpl",files:["a.v"],seconds:30,check:{kind:"script",file:"test.mjs"}};
	expect(validateTask(base)).toEqual(base);
	for (const overrides of [{files:["../a"]},{files:["C:/a"]},{seconds:0},{check:{kind:"unknown"}},{check:{kind:"script",file:"../script"}}]) expect(() => validateTask({...base,...overrides})).toThrow();
});
it("accepts held-out SystemVerilog debug tasks",async () => {
	const {validateTask} = await import("../src/project-tasks.ts");
	const task = {project:"rtl-debug",split:"heldout",files:["rtl/top.sv"],seconds:30,check:{kind:"icarus",file:"tb.sv"}};
	expect(validateTask(task)).toEqual(task);
});
it("copies only listed files and keeps the check private until the agent finishes",async () => {
	const {runProjectTask} = await import("../src/project-tasks.ts");
	const base = await fixture();
	const options = {...base,folder:path.join(base.folder,"pyrpl","task")};
	let files: string[] = [];
	const result = await runProjectTask(options,async (workspace) => {
		files = await readdir(workspace);
		await expect(access(path.join(options.folder,"check"))).rejects.toThrow();
	});
	expect(files).toEqual(["a.v"]);
	expect(result.verdict).toBe("PASS");
	expect(await readFile(path.join(options.folder,"check/test.mjs"),"utf8")).toContain("PASS");
});
it("skips Vivado before invoking the agent when unavailable",async () => {
	const {runProjectTask} = await import("../src/project-tasks.ts");
	const result = await runProjectTask({...await fixture("vivado"),hasVivado:()=>false},async () => {throw Error("unexpected agent");});
	expect(result.verdict).toBe("skipped: needs Vivado");
});
it("clears read-only permissions on copied workspace files",async () => {
	const {runProjectTask} = await import("../src/project-tasks.ts");
	const base = await fixture();
	await chmod(path.join(base.source,"a.v"),0o444);
	const result = await runProjectTask(base,async (workspace) => {
		await writeFile(path.join(workspace,"a.v"),"updated");
	});
	expect(result.verdict).toBe("PASS");
	expect(await readFile(path.join(base.folder,"work/a.v"),"utf8")).toBe("updated");
});
