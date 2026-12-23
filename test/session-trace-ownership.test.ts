import { expect, it, vi } from "vitest";
import { mkdtemp, mkdir, readFile, readdir, writeFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createSession, type ResumableSession } from "../src/session.ts";
import { readTrace } from "../src/traces.ts";

const idle = (s: ResumableSession) => new Promise<void>(r => s.subscribe(e => { if (e.type === "status" && e.state === "idle") r(); }));
it.each(["single", "steer", "three", "unchecked", "question", "cancel", "missing-time", "missing-usage", "estimated", "restart", "stop-before-resume"])("persists coherent execution and session trace metrics: %s", async scenario => {
 const root = await mkdtemp(path.join(os.tmpdir(), "trace-owner-"));
 const agentDir = path.join(root, "agent"); await mkdir(agentDir);
 await writeFile(path.join(agentDir, "agent.json"), JSON.stringify({ name: "fixture", tools: ["write_file", "read_file", "run_sim"] }));
 await writeFile(path.join(agentDir, "prompt.md"), "Follow requests.");
 await writeFile(path.join(root, "a.v"), "module a; endmodule\n");
 let clock = 1000;
 const now = vi.spyOn(Date, "now").mockImplementation(() => clock);
 const stages = new Map<number, number>();
 const produced: {owner:number; tokens:number; seconds:number}[] = [];
 const options = { id: "trace-owner", agentDir, workspace: root, runsDir: path.join(root, "runs"), server: { baseUrl: scenario === "estimated" ? "http://localhost:11434/v1" : "http://fake", model: "fixture-model", nativeTools: false }, commands: { compile: ["mock-compiler", "{files}"], simulate: ["mock-sim"] }, askFirst: false,
  exec: async () => ({ code:0, stdout:"PASS checked\n", stderr:"", timedOut:false, notFound:false }),
  fetchFn: async (_url: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
   const users = (JSON.parse(String(init?.body)).messages as {role:string;content:string}[]).filter(m => m.role === "user");
   const n = Number(users.flatMap(m => [...m.content.matchAll(/request-([1-4])/g)]).at(-1)![1]);
   const stage = stages.get(n) ?? 0; stages.set(n, stage + 1);
   const edit = `@tool write_file\npath: a.v\n---\nmodule a; localparam V=${n}; endmodule\n@end`;
   let reply = stage === 0 ? scenario === "question" && n === 2 ? "@tool read_file\npath: a.v\n@end" : edit : n === 1 && stage === 1 ? "@tool run_sim\nfiles: a.v\n@end" : `Done ${n}.`;
   if (scenario === "estimated") reply += "\n";
   const tokens = n * 100 + stage * 10;
   const usage = ["missing-usage", "estimated"].includes(scenario) ? undefined : {prompt_tokens:50+n,completion_tokens:tokens};
   produced.push({owner:n,tokens:usage ? tokens : 0,seconds:3});
   if (scenario === "missing-time") return Response.json({choices:[{message:{content:reply},finish_reason:"stop"}],usage});
   let pull = 0;
   return new Response(new ReadableStream({ pull(c) {
    clock += 1000;
    const parts = [reply.slice(0, 5), reply.slice(5)];
    if (pull < 2) c.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({choices:[{delta:{content:parts[pull++]}}]})}\n\n`));
    else if (pull++ === 2) {
     c.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({choices:[{delta:{},finish_reason:"stop"}],usage})}\n\ndata: [DONE]\n\n`));
    } else c.close();
   } }, {highWaterMark:0}), {headers:{"content-type":"text/event-stream"}});
  } };
 let session = await createSession(options);
 let sent = 1;
 session.subscribe(e => {
  if (scenario !== "single" && scenario !== "missing-time" && scenario !== "missing-usage" && scenario !== "estimated" && scenario !== "restart" && scenario !== "stop-before-resume" && e.type === "step" && e.status === "ok" && ((e.turn === 1 && e.tool === "run_sim") || (scenario === "three" && e.turn === 2 && e.tool === "write_file"))) {
   if (sent === e.turn) { sent++; session.send(`request-${sent}`); }
  }
  if (scenario === "cancel" && e.type === "step" && e.turn === 2 && e.status === "ok" && e.tool === "write_file") session.stop();
 });
 try {
  let done = idle(session); session.send("request-1"); await done;
  if (scenario === "restart") {
   const snapshot = JSON.parse(JSON.stringify(session.snapshot())); await session.close();
   session = await createSession({...options,id:"reopened"}); session.restore(snapshot);
   done = idle(session); session.send("request-2"); await done; sent = 2;
  }
  if (scenario === "stop-before-resume") { done = idle(session); session.send("request-2"); session.stop(); await done; }
  const traceDirs = await readdir(path.join(root,"runs"));
  const traceId = traceDirs.filter(n => n.includes("-session")).sort().at(-1)!;
  const summary = JSON.parse(await readFile(path.join(root,"runs",traceId,"summary.json"),"utf8"));
  const detail = (await readTrace(path.join(root,"runs"),traceId))!;
  const wt = session.events.filter(e => e.type === "walkthrough").at(-1)!;
  if (scenario === "single" || scenario === "three") {
   const owned = produced.filter(p=>p.owner===sent);
   expect(summary.tokensPerSec).toBe(Math.round(owned.reduce((n,p)=>n+p.tokens,0)/owned.reduce((n,p)=>n+p.seconds,0)*10)/10);
  }
  expect(summary.task).toBe(`request-${sent}`);
  expect(summary.verification ?? undefined).toEqual(wt.evidence);
  expect(summary.execution).toMatchObject({turn:sent,checkpoint:`turn ${sent}`,model:"fixture-model",modelCalls:wt.modelCalls,seconds:wt.seconds});
  if (scenario !== "estimated") expect(summary.execution.outputTokens).toBe(produced.filter(p => p.owner === sent).reduce((n,p)=>n+p.tokens,0));
  expect(detail.info.task).toBe(summary.task);
  expect(detail.verification).toEqual(wt.evidence);
  expect(detail.info.modelCalls).toBe(wt.modelCalls);
  expect(detail.elapsedMs).toBe(wt.seconds*1000);
  expect(detail.info.model).toBe(wt.model);
  expect(detail.info.tokensPerSec).toBe(wt.tokensPerSec);
  if (scenario === "missing-time" || scenario === "missing-usage" || scenario === "estimated") expect(summary.tokensPerSec).toBeUndefined();
  else {
   const owned = produced.filter(p=>p.owner===sent);
   const expected = Math.round(owned.reduce((n,p)=>n+p.tokens,0)/owned.reduce((n,p)=>n+p.seconds,0)*10)/10;
   expect(summary.tokensPerSec).toBe(expected);
   expect(wt.tokensPerSec).toBe(expected);
  }
  if (scenario !== "restart" && scenario !== "estimated") expect(summary.outputTokens).toBe(produced.reduce((n,p)=>n+p.tokens,0));
  if (scenario === "estimated") {
   expect(summary.execution.usageEstimated).toBe(true);
   const rows = (await readFile(path.join(root,"runs",traceId,"trace.jsonl"),"utf8")).trim().split("\n").map(l=>JSON.parse(l));
   expect(rows.some(e=>e.type==="response" && e.usageEstimated===true)).toBe(true);
  }
  if (scenario === "unchecked" || scenario === "cancel") expect(wt.verification).toBe("not-run");
  if (scenario === "question") { expect(wt.verification).toBe("not-applicable"); expect(detail.verification).toBeUndefined(); }
 } finally { await session.close(); now.mockRestore(); await rm(root,{recursive:true,force:true}); }
}, 10000);

it("loads historical event-only traces without requiring execution metadata", async () => {
 const root = await mkdtemp(path.join(os.tmpdir(), "legacy-owner-"));
 try {
  const dir = path.join(root,"legacy"); await mkdir(dir);
  await writeFile(path.join(dir,"trace.jsonl"), [
   {type:"run_start",agent:"legacy",model:"old",task:"historical task",t:"2026-01-01T00:00:00Z"},
   {type:"request",request:1,newMessages:[]},
   {type:"response",outputTokens:7,promptTokens:9},
   {type:"run_end",reason:"done",t:"2026-01-01T00:00:03Z"}
  ].map(e=>JSON.stringify(e)).join("\n"));
  const trace = (await readTrace(root,"legacy"))!;
  expect(trace.info).toMatchObject({agent:"legacy",model:"old",task:"historical task",modelCalls:1,ended:true});
  expect(trace.outputTokens).toBe(7); expect(trace.elapsedMs).toBe(3000); expect(trace.info.tokensPerSec).toBeUndefined();
 } finally { await rm(root,{recursive:true,force:true}); }
});
