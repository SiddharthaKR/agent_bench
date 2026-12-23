import { expect, it } from "vitest";
import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { createSession } from "../src/session.ts";
import { readCheckpoint, checkpointsDir } from "../src/checkpoints.ts";

it.each([false,true])("refuses a copied tb_checks placeholder without approval, checkpoint edits or stale verification (askFirst=%s)", async askFirst => {
 const root=await mkdtemp(path.join(os.tmpdir(),"session-omitted-"));
 const agentDir=path.join(root,"agent");await mkdir(agentDir);
 await writeFile(path.join(agentDir,"agent.json"),JSON.stringify({name:"fixture",tools:["run_sim","tb_checks"]}));
 await writeFile(path.join(agentDir,"prompt.md"),"Check the design and apply requested statements.");
 const bench='module tb;\ninitial begin\n// CHECKS BEGIN\n$display("PASS original");\n// CHECKS END\nend\nendmodule\n';
 await writeFile(path.join(root,"dut.sv"),'module dut; endmodule\n');
 await writeFile(path.join(root,"tb.sv"),bench);
 const replies=['@tool run_sim\nfiles: dut.sv tb.sv\n@end','@tool tb_checks\npath: tb.sv\n---\n(file text omitted; the current file is on disk)\n@end','Done.'];
 const session=await createSession({id:"placeholder",agentDir,workspace:root,runsDir:path.join(root,"runs"),askFirst,commands:{compile:["fixture-compiler","{files}"],simulate:["fixture-simulator"]},server:{baseUrl:"http://fake",model:"fixture"},exec:async()=>({code:0,stdout:"PASS original\n",stderr:"",timedOut:false,notFound:false}),fetchFn:async()=>Response.json({choices:[{message:{content:replies.shift()??"Done."},finish_reason:"stop"}],usage:{prompt_tokens:50,completion_tokens:10}})});
 session.subscribe(e=>{if(e.type==="proposal"&&e.state==="pending")session.resolve(e.id,true);});
 try{
  const done=new Promise<void>(r=>session.subscribe(e=>{if(e.type==="status"&&e.state==="idle")r();}));session.send("Check then apply the proposed update to the testbench.");await done;
  expect(await readFile(path.join(root,"tb.sv"),"utf8")).toBe(bench);
  expect(session.events.filter(e=>e.type==="proposal")).toEqual([]);
  const blocked=session.events.find(e=>e.type==="step"&&e.tool==="tb_checks");
  expect(blocked).toMatchObject({status:"error",result:expect.stringMatching(/placeholder.*Read tb\.sv/s)});
  expect(session.events.filter(e=>e.type==="file")).toEqual([]);
  const card=session.events.find(e=>e.type==="walkthrough");
  // This request made no edit: keep the real passing check without claiming an edit was verified.
  expect(card).toMatchObject({verification:"not-applicable",files:[],checks:[{tool:"run_sim",passed:true}]});
  if(card?.type==="walkthrough")expect(card.checks[0]?.ranBeforeLastEdit).toBeUndefined();
  const checkpoint=await readCheckpoint(checkpointsDir(path.join(root,"runs"),"placeholder"),1);
  expect(checkpoint?.files).toEqual([]);
 }finally{session.close();await rm(root,{recursive:true,force:true});}
},10000);
