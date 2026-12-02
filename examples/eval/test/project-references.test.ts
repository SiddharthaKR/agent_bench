import { it, expect } from "vitest";
import { mkdtemp, readFile, writeFile, mkdir, copyFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { checkProject,validateTask } from "../src/project-tasks.ts";

const projects = [
	{ project:"rtl-debug", source:"examples/eval/fixtures/rtl-debug", ids:["always-zero","one-cycle","fixed-point","stuck-fsm","reset-startup","reset-midwork","x-undriven","valid-ready-deadlock","axi-lite-write","latency-mismatch","fsm-default","signed-compare","axi-lite-bresp-hold","axis-tlast-drop","skid-buffer-overwrite","async-reset-sync","counter-wrap","fifo-full-flag","sat-add-overflow","blocking-in-ff","dev-gray-counter","dev-debounce-reset","dev-pwm-off-by-one","dev-crc8-shift","dev-axis-ready-comb","dev-uart-tx-stop","dev-mac-sign-extend","dev-x-default-output"] },
	{ project:"pyrpl", source:process.env.PYRPL_SOURCE ?? "C:/Users/siddh/Documents/Personal/DUMP/fpga_agent_ws/pyrpl/pyrpl/fpga", ids:["clip-direction","unity-width","product-truncation","pfd-width","pfd-hold-rails","lehmer-decimation","xor-seed-load","symmetric-clipping","pid-limit-offsets","pid-gain-binary-point","pid-readback-sign","pid-limit-order"] },
	{ project:"zcu208", source:process.env.ZCU208_SOURCE ?? "C:/Users/siddh/Documents/Personal/Study/ZCU208/RFSoC-PYNQ/boards/ZCU208/base", ids:["mgt-clock","emit-bin","implementation-strategy","build-jobs"] },
];
for (const {project,source,ids} of projects) for (const id of ids) {
	it.skipIf(!existsSync(source))(`${project}/${id} rejects the starting design and accepts the reference`, async () => {
		const folder = await mkdtemp(path.join(os.tmpdir(),"reference-"));
		const dir = path.resolve("examples/eval/tasks",project,id);
		const task = validateTask(JSON.parse(await readFile(path.join(dir,"task.json"),"utf8")));
		for (const file of task.files) {
			await mkdir(path.dirname(path.join(folder,file)),{recursive:true});
			await copyFile(path.join(source,file),path.join(folder,file));
		}
		if(project === "pyrpl" || project === "rtl-debug") execFileSync("iverilog",["-g2012","-tnull",...task.files],{cwd:folder});
		const check = () => checkProject(task,folder,path.join(dir,"check"),folder);
		expect((await check()).ok).toBe(false);
		const file = path.join(folder,task.files[0]!);
		let design = (await readFile(file,"utf8")).replaceAll("\r\n","\n");
		const edits: [string,string,string?][] = JSON.parse(await readFile(path.join(dir,"check/reference/edits.json"),"utf8"));
		for (const [before,after,all] of edits) {
			expect(design).toContain(before);
			design = all === "all" ? design.replaceAll(before,()=>after) : design.replace(before,()=>after);
		}
		await writeFile(file,design);
		const result = await check();
		expect(result.ok,result.text).toBe(true);
	});
}
