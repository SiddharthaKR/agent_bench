import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { evaluateQueue, QUEUE_EVALUATOR_SOURCE, queueMonitorPorts, resolveQueueContract, type QueueContract, type QueueObservation, type QueueVerdict } from "../src/factory/queue-contract.ts";

const fixtures = path.resolve(import.meta.dirname, "fixtures");
const goodFifo = path.join(fixtures, "projects/fifo-active-srcset/hw/rtl/sync_fifo.sv");
const wrongWrap = path.join(fixtures, "a6-replay/l-oss3-sync_fifo.sv");

const port = (name: string, direction: string, width = 1) => ({ name, direction, width });
const fifoPorts = [port("clk", "input"), port("rst", "input"), port("wr_en", "input"), port("wr_data", "input", 8), port("rd_en", "input"), port("rd_data", "output", 8), port("full", "output"), port("empty", "output")];
const streamPorts = [port("clk", "input"), port("rst", "input"), port("in_valid", "input"), port("in_data", "input", 8), port("out_ready", "input"), port("in_ready", "output"), port("out_valid", "output"), port("out_data", "output", 8)];
const EN = "The FIFO in stream_top holds only 15 words instead of 16. Fix it and run synthesis only.";
const JA = "stream_top の FIFO が 16 ワードではなく 15 ワードしか保持しません。修正して、合成のみ実行してください。";

function contractFor(ports = fifoPorts, request = "The FIFO holds only 15 words instead of 16.", params: Record<string, string> = { DEPTH: "16" }, module = "sync_fifo"): QueueContract {
	const r = resolveQueueContract({ request, module, ports, params });
	if (!r.ok) throw new Error(r.reason);
	return r.contract;
}

describe("queue contract resolution", () => {
	it("resolves the intended capacity from the English request and the stream roles", () => {
		const r = resolveQueueContract({ request: EN, module: "stream_top", ports: streamPorts, params: { DEPTH: "16" }, instancePath: "stream_top.u_fifo", sources: { "sync_fifo.sv": "x" } });
		expect(r.ok).toBe(true);
		if (!r.ok) return;
		expect(r.contract.capacity).toBe(16);
		expect(r.contract.capacitySource).toBe("request");
		expect(r.contract.requirement.id).toBe("capacity");
		expect(r.contract.simultaneousAtFull).toBe("unresolved");
		expect(r.contract.roles).toMatchObject({ clock: "clk", reset: { name: "rst", activeLow: false }, inValid: "in_valid", inReady: { name: "in_ready", inverted: false }, outValid: { name: "out_valid", inverted: false }, outReady: "out_ready", inData: "in_data", outData: "out_data" });
		expect(r.contract.sources["sync_fifo.sv"]).toMatch(/^[0-9a-f]{64}$/);
		expect(queueMonitorPorts(r.contract)).toEqual(["rst", "in_valid", "in_ready", "in_data", "out_valid", "out_ready", "out_data"]);
	});

	it("resolves the intended capacity from the Japanese request", () => {
		const r = resolveQueueContract({ request: JA, module: "stream_top", ports: streamPorts, params: {} });
		expect(r.ok && r.contract.capacity).toBe(16);
		expect(r.ok && r.contract.capacitySource).toBe("request");
	});

	it("maps FIFO style ports with inverted full and empty flags", () => {
		const c = contractFor();
		expect(c.roles).toMatchObject({ inValid: "wr_en", inReady: { name: "full", inverted: true }, outReady: "rd_en", outValid: { name: "empty", inverted: true }, inData: "wr_data", outData: "rd_data" });
	});

	it("takes capacity from the parameter when the request gives no number, and recognizes active-low reset", () => {
		const ports = fifoPorts.map((p) => (p.name === "rst" ? port("rst_n", "input") : p));
		const r = resolveQueueContract({ request: "The FIFO refuses writes too early.", module: "sync_fifo", ports, params: { DEPTH: "16" } });
		expect(r.ok && r.contract.capacity).toBe(16);
		expect(r.ok && r.contract.capacitySource).toBe("parameter");
		expect(r.ok && r.contract.roles.reset).toEqual({ name: "rst_n", activeLow: true });
	});

	it("asks a narrow question in the request language when the request and parameter disagree", () => {
		const en = resolveQueueContract({ request: EN, module: "stream_top", ports: streamPorts, params: { DEPTH: "8" } });
		expect(en).toMatchObject({ ok: false, kind: "unresolved" });
		expect(!en.ok && en.question).toMatch(/16 words.*8/);
		const ja = resolveQueueContract({ request: JA, module: "stream_top", ports: streamPorts, params: { DEPTH: "8" } });
		expect(!ja.ok && ja.kind).toBe("unresolved");
		expect(!ja.ok && ja.question).toMatch(/[\u3040-\u30ff]/);
	});

	it("is unresolved with no number and no depth parameter, and not-a-queue for other modules", () => {
		expect(resolveQueueContract({ request: "The FIFO refuses writes too early.", module: "sync_fifo", ports: fifoPorts, params: {} })).toMatchObject({ ok: false, kind: "unresolved" });
		const counter = [port("clk", "input"), port("rst", "input"), port("en", "input"), port("count", "output", 8)];
		expect(resolveQueueContract({ request: EN, module: "counter", ports: counter, params: {} })).toMatchObject({ ok: false, kind: "not-a-queue" });
		expect(resolveQueueContract({ request: EN, module: "two_clock", ports: [...fifoPorts, port("rd_clk", "input")], params: { DEPTH: "16" } })).toMatchObject({ ok: false, kind: "not-a-queue" });
	});
});

// A behavioral model that stands in for the DUT when producing synthetic observations. `fullAt` is where it raises full.
function model(steps: [number, number][], opts: { fullAt?: number; swap?: boolean; unknownWrite?: boolean } = {}): QueueObservation[] {
	const cap = 16, fullAt = opts.fullAt ?? 16;
	const q: number[] = [];
	const out: QueueObservation[] = [];
	const bin = (n: number) => (n & 255).toString(2).padStart(8, "0");
	steps.forEach(([w, r], i) => {
		const full = q.length >= fullAt, empty = q.length === 0;
		let head = q.length ? q[0]! : 0;
		if (opts.swap && q.length > 2 && i > 20) head = q[1]!;
		out.push({ cycle: i + 2, values: { rst: "0", wr_en: opts.unknownWrite && i === 3 ? "x" : String(w), wr_data: bin(i), full: full ? "1" : "0", rd_en: String(r), rd_data: bin(head), empty: empty ? "1" : "0" } });
		const accept = w && q.length < Math.min(cap, fullAt);
		if (r && !empty) q.shift();
		if (accept) q.push(i);
	});
	return out;
}
const rep = (n: number, s: [number, number]): [number, number][] => Array.from({ length: n }, () => s);

describe("queue evaluator on synthetic observations", () => {
	const c = contractFor();
	const noDrain = rep(18, [1, 0]);

	it("exposes plain JavaScript source", () => {
		expect(QUEUE_EVALUATOR_SOURCE).toContain("function evaluateQueue(contract, observations)");
		expect(QUEUE_EVALUATOR_SOURCE).not.toMatch(/\bimport\b|\bexport\b|: (?:number|string|boolean)\b/);
	});

	it("passes a correct DUT on a no-drain fill with the decisive sample covered", () => {
		const v = evaluateQueue(c, model(noDrain));
		expect(v.kind).toBe("pass");
		if (v.kind !== "pass") return;
		expect(v.coverage).toMatchObject({ maxOccupancy: 16, reachedCapacityMinus1WithWrite: true, reachedFull: true });
		expect(v.coverage.blockedWritesAtFull).toBeGreaterThan(0);
	});

	it("demonstrates the premature-full defect at word 16 after 15 stored", () => {
		const v = evaluateQueue(c, model(noDrain, { fullAt: 15 }));
		expect(v).toMatchObject({ kind: "mismatch", signal: "full", expected: "0", observed: "1", occupancy: 15, requirement: "capacity", concerns: "capacity" });
		expect((v as { text: string }).text).toBe("cycle 17: full expected 0 observed 1 with 15 stored (capacity 16)");
	});

	it("is inconclusive, not a pass or a failure, when the sink is held ready and the queue drains (the overnight stimulus)", () => {
		const drain = rep(30, [1, 1]);
		for (const fullAt of [16, 15]) {
			const v = evaluateQueue(c, model(drain, { fullAt }));
			expect(v.kind).toBe("inconclusive");
			expect((v as { reason: string }).reason).toMatch(/never held 15 words.*maximum/);
		}
	});

	it("is inconclusive when the stimulus stops at 14 writes", () => {
		expect(evaluateQueue(c, model(rep(14, [1, 0]))).kind).toBe("inconclusive");
	});

	it("rejects unknown handshake inputs and an empty observation set", () => {
		expect(evaluateQueue(c, model(noDrain, { unknownWrite: true })).kind).toBe("invalid");
		expect(evaluateQueue(c, []).kind).toBe("invalid");
		expect(evaluateQueue(c, model(noDrain).map((o) => ({ ...o, values: { ...o.values, rst: "1" } }))).kind).toBe("invalid");
	});

	it("reports a data order error as another discrepancy", () => {
		const steps: [number, number][] = [...rep(16, [1, 0]), ...rep(30, [0, 1])];
		const v = evaluateQueue(c, model(steps, { swap: true }));
		expect(v).toMatchObject({ kind: "mismatch", signal: "rd_data", concerns: "other" });
	});

	it("does not judge a simultaneous write and read at full when the policy is unresolved", () => {
		const steps: [number, number][] = [...rep(16, [1, 0]), [1, 1], ...rep(3, [1, 0])];
		// The design's own choice is followed at that sample and counted as unjudged; everything after it is still judged.
		const v: QueueVerdict = evaluateQueue(c, model(steps));
		expect(v.kind).toBe("pass");
		expect((v as { coverage: Record<string, unknown> }).coverage.simultaneousAtFullUnjudged).toBe(1);
		// A premature-full design is still caught before that sample.
		expect(evaluateQueue(c, model(steps, { fullAt: 15 })).kind).not.toBe("pass");
	});

	it("judges the stated policy when the request resolves it", () => {
		const blocked = contractFor(fifoPorts, "The FIFO holds 15 words instead of 16. At full, a write in the same cycle as a read must be refused.");
		expect(blocked.simultaneousAtFull).toBe("blocked");
		const steps: [number, number][] = [...rep(16, [1, 0]), [1, 1], ...rep(3, [1, 0])];
		expect(evaluateQueue(blocked, model(steps)).kind).toBe("pass");
	});
});

// Real Icarus controls. The test monitor samples the role ports at posedge, before any non-blocking update, as the harness monitor does.
const hasIcarus = spawnSync("iverilog", ["-V"], { encoding: "utf8" }).status === 0;

function bench(steps: [number, number][]): string {
	const rom = steps.map(([w, r], i) => `\t\tsteps[${i}] = 2'b${w}${r};`).join("\n");
	return `module tb;
	reg clk = 0, rst = 1, wr_en = 0, rd_en = 0;
	reg [7:0] wr_data = 0;
	wire [7:0] rd_data;
	wire full, empty;
	integer cyc = 0, i;
	reg [1:0] steps [0:${steps.length - 1}];
	sync_fifo #(.WIDTH(8), .DEPTH(16)) dut (.clk(clk), .rst(rst), .wr_en(wr_en), .wr_data(wr_data), .rd_en(rd_en), .rd_data(rd_data), .full(full), .empty(empty));
	always #5 clk = ~clk;
	always @(posedge clk) begin
		$display("AB_OBS %0d rst=%b wr_en=%b wr_data=%b full=%b rd_en=%b rd_data=%b empty=%b", cyc, rst, wr_en, wr_data, full, rd_en, rd_data, empty);
		cyc = cyc + 1;
	end
	initial begin
${rom}
		repeat (2) @(posedge clk);
		@(negedge clk) rst = 0;
		for (i = 0; i < ${steps.length}; i = i + 1) begin
			wr_en = steps[i][1]; rd_en = steps[i][0]; wr_data = i;
			@(negedge clk);
		end
		$finish;
	end
endmodule
`;
}

function observe(rtl: string, steps: [number, number][]): QueueObservation[] {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ab-queue-"));
	try {
		fs.writeFileSync(path.join(dir, "tb.sv"), bench(steps));
		const out = path.join(dir, "sim.vvp");
		const compile = spawnSync("iverilog", ["-g2012", "-o", out, path.join(dir, "tb.sv"), rtl], { encoding: "utf8" });
		if (compile.status !== 0) throw new Error(compile.stderr);
		const run = spawnSync("vvp", [out], { encoding: "utf8" });
		return run.stdout.split(/\r?\n/).filter((l) => l.startsWith("AB_OBS ")).map((line) => {
			const [, cycle, ...pairs] = line.trim().split(/\s+/);
			return { cycle: Number(cycle), values: Object.fromEntries(pairs.map((p) => p.split("=") as [string, string])) };
		});
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
}

// NOTE: step tuples are [write, read]; the bench ROM stores {write, read} so bit 1 is write.
describe.skipIf(!hasIcarus)("queue evaluator on real Icarus controls", () => {
	const c = contractFor();
	const prematureDir = fs.mkdtempSync(path.join(os.tmpdir(), "ab-premature-"));
	const premature = path.join(prematureDir, "sync_fifo.sv");
	const original = "assign full = wr_ptr[AW-1:0] == rd_ptr[AW-1:0] && wr_ptr[AW] != rd_ptr[AW];";
	const goodText = fs.readFileSync(goodFifo, "utf8");
	expect(goodText).toContain(original);
	fs.writeFileSync(premature, goodText.replace(original, "logic [AW:0] occ_w; assign occ_w = wr_ptr - rd_ptr; assign full = occ_w >= DEPTH - 1;"));
	const noDrain = rep(18, [1, 0]);
	const draining = rep(40, [1, 1]);
	const wrap: [number, number][] = [];
	for (let round = 0; round < 4; round++) wrap.push(...rep(16, [1, 0]), ...rep(17, [0, 1]));

	it("no-drain fill: mismatch on the premature-full variant, pass on the correct FIFO", () => {
		expect(evaluateQueue(c, observe(goodFifo, noDrain)).kind).toBe("pass");
		expect(evaluateQueue(c, observe(premature, noDrain))).toMatchObject({ kind: "mismatch", signal: "full", occupancy: 15, concerns: "capacity" });
	});

	it("draining stimulus (the overnight shape) is inconclusive on both and never evidence", () => {
		expect(evaluateQueue(c, observe(goodFifo, draining)).kind).toBe("inconclusive");
		expect(evaluateQueue(c, observe(premature, draining)).kind).toBe("inconclusive");
	});

	it("fill-drain-wrap: mismatch on the wrong-wrap repair, pass with wrap coverage on the correct FIFO", () => {
		const good = evaluateQueue(c, observe(goodFifo, wrap));
		expect(good.kind).toBe("pass");
		expect(good.kind === "pass" && good.coverage).toMatchObject({ reachedFull: true, drainedFromFull: true, ordered: true });
		expect(good.kind === "pass" && good.coverage.wraps).toBeGreaterThanOrEqual(3);
		expect(evaluateQueue(c, observe(wrongWrap, wrap)).kind).toBe("mismatch");
	});
});
