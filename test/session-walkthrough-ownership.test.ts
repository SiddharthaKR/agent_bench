import { expect, it } from "vitest";
import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createSession, type ResumableSession } from "../src/session.ts";

const rtl = (n: number) => `module a; localparam VALUE=${n}; endmodule\n`;
const idle = (s: ResumableSession) => new Promise<void>(r => s.subscribe(e => { if (e.type === "status" && e.state === "idle") r(); }));

it.each(["edit", "question", "edit-after-check", "stop", "stop-steered"])("isolates completed work from steering: %s", async scenario => {
 const root = await mkdtemp(path.join(os.tmpdir(), "walkthrough-owner-"));
 const agentDir = path.join(root, "agent"); await mkdir(agentDir);
 await writeFile(path.join(agentDir, "agent.json"), JSON.stringify({ name: "fixture", tools: ["write_file", "read_file", "run_sim"] }));
 await writeFile(path.join(agentDir, "prompt.md"), "Follow requests.");
 await writeFile(path.join(root, "a.v"), rtl(0));
 const stages = new Map<string, number>();
 const options = { id: "isolation", agentDir, workspace: root, runsDir: path.join(root, "runs"), server: { baseUrl: "http://fake", model: "fixture" }, commands: { compile: ["mock-compiler", "{files}"], simulate: ["mock-sim"] }, askFirst: false,
  exec: async () => ({ code: 0, stdout: "PASS checked output\n", stderr: "", timedOut: false, notFound: false }),
  fetchFn: async (_url: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
   const users = (JSON.parse(String(init?.body)).messages as {role:string;content:string}[]).filter(m => m.role === "user");
   const request = users.flatMap(m => [...m.content.matchAll(/request-([AB])/g)]).at(-1)![1]!;
   const stage = stages.get(request) ?? 0; stages.set(request, stage + 1);
   const write = (n: number) => `@tool write_file\npath: a.v\n---\n${rtl(n)}@end`;
   const reply = request === "A" ? [write(1), "@tool run_sim\nfiles: a.v\n@end", "Done A."][stage] : scenario === "question" ? ["@tool read_file\npath: a.v\n@end", "Read answer."][stage] : [write(2), ...(scenario === "edit-after-check" ? ["@tool run_sim\nfiles: a.v\n@end", write(3)] : []), "Done B."][stage];
   return Response.json({ choices: [{ message: { content: reply ?? "Done." }, finish_reason: "stop" }] });
  } };
 const session = await createSession(options);
 let sent = false;
 session.subscribe(e => {
  if (!sent && e.type === "step" && e.tool === "run_sim" && e.status === "ok") {
   sent = true; session.send("request-B");
   if (scenario === "stop") session.stop();
  }
  if (scenario === "stop-steered" && e.type === "step" && e.turn === 2 && e.tool === "write_file" && e.status === "ok") {
   session.send("cancelled-follow-up"); session.stop();
  }
 });
 let reopened: ResumableSession | undefined;
 try {
  const done = idle(session); session.send("request-A"); await done;
  const cards = session.events.filter(e => e.type === "walkthrough");
  const a = cards.find(e => e.turn === 1);
  expect(a?.checks.some(c => c.tool === "run_sim" && c.passed)).toBe(true);
  expect(a?.verification).toBe("passed");
  expect(a?.evidence?.checkpoint).toBe("turn 1");
  const b = cards.find(e => e.turn === 2);
  if (scenario === "stop") {
   expect(b).toBeUndefined();
   expect(JSON.stringify(session.snapshot().messages)).not.toContain("request-B");
  } else {
   expect(b).toBeDefined();
   expect(b?.files.map(f => f.path)).toEqual(scenario === "question" ? [] : ["a.v"]);
   expect(b?.checks).toHaveLength(scenario === "edit-after-check" ? 1 : 0);
   expect(b?.verification).toBe(scenario === "question" ? "not-applicable" : scenario === "edit-after-check" ? "stale" : "not-run");
   if (scenario !== "question") expect(b?.evidence?.checkpoint).toBe("turn 2");
   if (scenario === "stop-steered") {
    expect(cards.some(e => e.turn === 3)).toBe(false);
    expect(JSON.stringify(session.snapshot().messages)).not.toContain("cancelled-follow-up");
   }
   const restore = await session.restoreCheckpoint!(2, "both"); expect(restore.skipped).toEqual([]);
   expect(await readFile(path.join(root, "a.v"), "utf8")).toBe(rtl(1));
   reopened = await createSession({ ...options, id: "reopened" });
   reopened.restore(JSON.parse(JSON.stringify(session.snapshot())));
   expect(reopened.events.filter(e => e.type === "walkthrough")).toEqual([a]);
   expect(JSON.stringify(reopened.snapshot().messages)).not.toContain("request-B");
  }
 } finally { session.close(); await reopened?.close(); await rm(root, {recursive:true,force:true}); }
}, 10000);
