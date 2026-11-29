import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readAgentDetail } from "../src/agent-store.ts";
import { pickTools } from "../src/tools/index.ts";
import type { Exec, ExecResult, ToolContext } from "../src/types.ts";
import type {
	NetCaptureResult,
	NetCountersResult,
	NetExpectResult,
	NetIperfResult,
	NetLatencyResult,
} from "../src/shared/net.ts";

const FIXTURES = path.resolve("test/fixtures/net");
const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
	const dir = await mkdtemp(path.join(os.tmpdir(), "ab-net-tools-"));
	tempDirs.push(dir);
	return dir;
}

afterEach(async () => {
	while (tempDirs.length > 0) {
		await rm(tempDirs.pop()!, { recursive: true, force: true });
	}
});

type CallLog = { command: string; args: string[] };

function makeFakeExec(
	handler: (command: string, args: string[], calls: CallLog[]) => ExecResult | Promise<ExecResult>,
): { exec: Exec; calls: CallLog[] } {
	const calls: CallLog[] = [];
	const exec: Exec = async (command, args) => {
		calls.push({ command, args });
		return handler(command, args, calls);
	};
	return { exec, calls };
}

function makeCtx(workspace: string, exec: Exec, extra?: Record<string, unknown>): ToolContext {
	return {
		workspace,
		exec,
		commands: { compile: [], simulate: [] },
		hosts: {
			srvA: { ssh: "lab-a", role: "sender" },
			srvB: { ssh: "lab-b", role: "receiver" },
			local: { role: "local" },
		},
		...extra,
	} as ToolContext;
}

describe("network measurement tools (N2)", () => {
	it("net_iperf starts server, runs TCP iperf3 -J with netns, stops server, keeps raw JSON in netResult", async () => {
		const ws = await makeTempDir();
		const tcpFixture = await readFile(path.join(FIXTURES, "iperf3-tcp.json"), "utf8");
		const { exec, calls } = makeFakeExec((cmd, args) => {
			const script = args[args.length - 1] ?? "";
			if (cmd === "ssh" && script.includes("command -v tmux")) {
				return { code: 0, stdout: "BACKEND=tmux\n", stderr: "", timedOut: false, notFound: false };
			}
			if (cmd === "ssh" && script.includes("tail -n")) {
				return { code: 0, stdout: "Server listening on 5201\n", stderr: "", timedOut: false, notFound: false };
			}
			if (cmd === "ssh" && script.includes("iperf3 -c")) {
				return { code: 0, stdout: tcpFixture, stderr: "", timedOut: false, notFound: false };
			}
			return { code: 0, stdout: "", stderr: "", timedOut: false, notFound: false };
		});

		const [netIperf] = pickTools(["net_iperf"]);
		const ctx = makeCtx(ws, exec);
		const res = await netIperf!.run({
			client: "srvA",
			server: "srvB",
			time: 2,
			parallel: 2,
			clientNetns: "ns-tx",
			serverNetns: "ns-rx",
			target: "10.0.0.2",
		}, ctx);

		expect(res.ok).toBe(true);
		expect(res.text.split("\n").length).toBeLessThanOrEqual(40);
		expect(res.text).toContain("94.7 Gbit/s");
		expect(res.text).toContain("Retransmits: 1");
		expect(res.text).toContain("Stream");
		expect(res.text).not.toContain('"sum_received"');

		const startCall = calls.find((c) => (c.args[c.args.length - 1] ?? "").includes("command -v tmux"));
		expect(startCall?.args[startCall.args.length - 1]).toContain("ip netns exec ns-rx iperf3 -s");
		const clientCall = calls.find((c) => (c.args[c.args.length - 1] ?? "").includes("iperf3 -c"));
		expect(clientCall?.args[clientCall.args.length - 1]).toContain("ip netns exec ns-tx iperf3 -c '10.0.0.2' -J -t 2 -p 5201 -P 2");
		const stopCall = calls.find((c) => (c.args[c.args.length - 1] ?? "").includes("tmux kill-session"));
		expect(stopCall).toBeDefined();

		const data = res.netResult as NetIperfResult;
		expect(data.kind).toBe("iperf");
		expect(data.protocol).toBe("tcp");
		expect(data.totalGbps).toBeCloseTo(94.71, 1);
		expect(data.intervals).toHaveLength(2);
		expect(data.streams).toHaveLength(2);
		expect(data.retransmits).toBe(1);
		expect(data.cpuHostPercent).toBe(18.4);
		expect(data.raw).toBeDefined();
	});

	it("net_iperf parses UDP jitter, loss %, and respects askRemote safety", async () => {
		const ws = await makeTempDir();
		const udpFixture = await readFile(path.join(FIXTURES, "iperf3-udp.json"), "utf8");
		const { exec } = makeFakeExec((cmd, args) => {
			const script = args[args.length - 1] ?? "";
			if (cmd === "ssh" && script.includes("command -v tmux")) {
				return { code: 0, stdout: "BACKEND=tmux\n", stderr: "", timedOut: false, notFound: false };
			}
			if (cmd === "ssh" && script.includes("tail -n")) {
				return { code: 0, stdout: "Server listening on 5201\n", stderr: "", timedOut: false, notFound: false };
			}
			if (cmd === "ssh" && script.includes("iperf3 -c")) {
				return { code: 0, stdout: udpFixture, stderr: "", timedOut: false, notFound: false };
			}
			return { code: 0, stdout: "", stderr: "", timedOut: false, notFound: false };
		});

		const [netIperf] = pickTools(["net_iperf"]);
		const blocked = await netIperf!.run(
			{ client: "srvA", server: "srvB", udp: "true", bitrate: "10G" },
			makeCtx(ws, exec, { askRemote: true, onQuestion: async () => "no" }),
		);
		expect(blocked.ok).toBe(false);
		expect(blocked.text).toMatch(/rejected|approval/i);

		const res = await netIperf!.run(
			{ client: "srvA", server: "srvB", udp: "true", bitrate: "10G", reverse: "true" },
			makeCtx(ws, exec),
		);
		expect(res.ok).toBe(true);
		expect(res.text).toContain("10.0 Gbit/s");
		expect(res.text).toContain("Jitter: 0.042 ms");
		expect(res.text).toContain("Loss:");
		const data = res.netResult as NetIperfResult;
		expect(data.protocol).toBe("udp");
		expect(data.jitterMs).toBeCloseTo(0.042, 3);
		expect(data.lostPackets).toBe(12);
	});

	it("net_counters snapshots ethtool -S and ip -s link, returns only changed counters with drops/out_of_buffer first", async () => {
		const ws = await makeTempDir();
		const ethBefore = await readFile(path.join(FIXTURES, "ethtool-mlx5-before.txt"), "utf8");
		const ethAfter = await readFile(path.join(FIXTURES, "ethtool-mlx5-after.txt"), "utf8");
		const ipBefore = await readFile(path.join(FIXTURES, "ip-link-before.txt"), "utf8");
		const ipAfter = await readFile(path.join(FIXTURES, "ip-link-after.txt"), "utf8");
		let phase: "before" | "after" = "before";

		const { exec } = makeFakeExec((_cmd, args) => {
			const script = args[args.length - 1] ?? "";
			if (script.includes("ethtool -S")) {
				return { code: 0, stdout: phase === "before" ? ethBefore : ethAfter, stderr: "", timedOut: false, notFound: false };
			}
			if (script.includes("ip -s link")) {
				return { code: 0, stdout: phase === "before" ? ipBefore : ipAfter, stderr: "", timedOut: false, notFound: false };
			}
			return { code: 0, stdout: "", stderr: "", timedOut: false, notFound: false };
		});

		const [netCounters] = pickTools(["net_counters"]);
		const ctx = makeCtx(ws, exec);

		const startRes = await netCounters!.run({ hosts: "srvA", ifaces: "ens1f0np0", action: "start" }, ctx);
		expect(startRes.ok).toBe(true);

		phase = "after";
		const stopRes = await netCounters!.run({ hosts: "srvA", ifaces: "ens1f0np0", action: "stop" }, ctx);
		expect(stopRes.ok).toBe(true);
		expect(stopRes.text.split("\n").length).toBeLessThanOrEqual(40);
		expect(stopRes.text).toContain("rx_out_of_buffer");
		expect(stopRes.text).not.toContain("rx_crc_errors_phy");

		const data = stopRes.netResult as NetCountersResult;
		expect(data.kind).toBe("counters");
		expect(data.changes.every((c) => c.delta !== 0)).toBe(true);
		expect(data.changes[0]!.priority).toBe(true);
		const firstNonPriorityIdx = data.changes.findIndex((c) => !c.priority);
		const lastPriorityIdx = data.changes.map((c) => c.priority).lastIndexOf(true);
		expect(lastPriorityIdx).toBeLessThan(firstNonPriorityIdx);
	});

	it("net_counters falls back to /sys/class/net/<if>/statistics when ethtool -S fails", async () => {
		const ws = await makeTempDir();
		let phase: "before" | "after" = "before";
		const { exec } = makeFakeExec((_cmd, args) => {
			const script = args[args.length - 1] ?? "";
			if (script.includes("ethtool -S")) {
				return { code: 1, stdout: "", stderr: "Operation not supported", timedOut: false, notFound: false };
			}
			if (script.includes("/sys/class/net/eth0/statistics")) {
				const rxDrops = phase === "before" ? 0 : 5;
				const rxBytes = phase === "before" ? 1000 : 2000;
				return {
					code: 0,
					stdout: `/sys/class/net/eth0/statistics/rx_dropped:${rxDrops}\n/sys/class/net/eth0/statistics/rx_bytes:${rxBytes}\n`,
					stderr: "",
					timedOut: false,
					notFound: false,
				};
			}
			return { code: 1, stdout: "", stderr: "", timedOut: false, notFound: false };
		});

		const [netCounters] = pickTools(["net_counters"]);
		const ctx = makeCtx(ws, exec);
		await netCounters!.run({ hosts: "srvA", ifaces: "eth0", action: "start" }, ctx);
		phase = "after";
		const stopRes = await netCounters!.run({ hosts: "srvA", ifaces: "eth0", action: "stop" }, ctx);
		expect(stopRes.ok).toBe(true);
		const data = stopRes.netResult as NetCountersResult;
		expect(data.changes.find((c) => c.name === "rx_dropped")?.delta).toBe(5);
	});

	it("net_capture caps duration, runs tcpdump + tshark, digests flows/VXLAN/GENEVE/rate/reordering/malformed, and keeps pcap path", async () => {
		const ws = await makeTempDir();
		const tsharkFixture = await readFile(path.join(FIXTURES, "tshark-fields.txt"), "utf8");
		const { exec, calls } = makeFakeExec((_cmd, args) => {
			const script = args[args.length - 1] ?? "";
			if (script.includes("tshark")) {
				return { code: 0, stdout: tsharkFixture, stderr: "", timedOut: false, notFound: false };
			}
			return { code: 0, stdout: "", stderr: "", timedOut: false, notFound: false };
		});

		const [netCapture] = pickTools(["net_capture"]);
		const res = await netCapture!.run({
			host: "srvB",
			iface: "ens1f0np0",
			filter: "port 5201 or port 4789",
			seconds: 120,
		}, makeCtx(ws, exec));

		expect(res.ok).toBe(true);
		expect(res.text.split("\n").length).toBeLessThanOrEqual(40);
		expect(res.text).toContain("host_fetch");
		expect(res.text).toContain("/tmp/ab-capture-");

		const tcpdumpCall = calls.find((c) => (c.args[c.args.length - 1] ?? "").includes("tcpdump"));
		expect(tcpdumpCall?.args[tcpdumpCall.args.length - 1]).toContain("-G 60");
		expect(tcpdumpCall?.args[tcpdumpCall.args.length - 1]).toContain("-s 128");

		const data = res.netResult as NetCaptureResult;
		expect(data.kind).toBe("capture");
		expect(data.seconds).toBe(60);
		expect(data.snaplen).toBe(128);
		expect(data.packets).toBe(6);
		expect(data.bytes).toBe(7622);
		expect(data.reordering).toBe(2);
		expect(data.malformed).toBe(1);
		expect(data.ratePer100ms.length).toBeGreaterThanOrEqual(3);
		expect(data.flows.some((f) => f.vlan === 100)).toBe(true);
		expect(data.flows.some((f) => f.tunnel?.kind === "vxlan" && f.tunnel.vni === 42 && f.inner?.dst === "10.10.0.2")).toBe(true);
		expect(data.flows.some((f) => f.tunnel?.kind === "geneve" && f.tunnel.vni === 77 && f.inner?.dport === 9001)).toBe(true);
	});

	it("net_latency parses ping and sockperf min/avg/p99/max RTT and loss", async () => {
		const ws = await makeTempDir();
		const pingFixture = await readFile(path.join(FIXTURES, "ping.txt"), "utf8");
		const sockperfFixture = await readFile(path.join(FIXTURES, "sockperf.txt"), "utf8");
		const { exec } = makeFakeExec((_cmd, args) => {
			const script = args[args.length - 1] ?? "";
			if (script.includes("sockperf")) {
				return { code: 0, stdout: sockperfFixture, stderr: "", timedOut: false, notFound: false };
			}
			return { code: 0, stdout: pingFixture, stderr: "", timedOut: false, notFound: false };
		});

		const [netLatency] = pickTools(["net_latency"]);
		const ctx = makeCtx(ws, exec);

		const pingRes = await netLatency!.run({ from: "srvA", to: "10.0.0.2", tool: "ping", seconds: 2 }, ctx);
		expect(pingRes.ok).toBe(true);
		expect(pingRes.text).toContain("min 0.118 ms");
		expect(pingRes.text).toContain("loss 0%");
		const pingData = pingRes.netResult as NetLatencyResult;
		expect(pingData.minMs).toBeCloseTo(0.118, 3);
		expect(pingData.avgMs).toBeCloseTo(0.161, 3);
		expect(pingData.maxMs).toBeCloseTo(0.289, 3);
		expect(pingData.p99Ms).toBeDefined();

		const sockRes = await netLatency!.run({ from: "srvA", to: "10.0.0.2", tool: "sockperf", seconds: 2 }, ctx);
		expect(sockRes.ok).toBe(true);
		const sockData = sockRes.netResult as NetLatencyResult;
		expect(sockData.tool).toBe("sockperf");
		expect(sockData.minMs).toBeCloseTo(0.0091, 4);
		expect(sockData.avgMs).toBeCloseTo(0.01425, 4);
		expect(sockData.p99Ms).toBeCloseTo(0.0285, 4);
		expect(sockData.maxMs).toBeCloseTo(0.0824, 4);
	});

	it("net_expect checks throughput, loss, retransmits, flow count/vlan, and counter delta rules", async () => {
		const ws = await makeTempDir();
		const [netExpect] = pickTools(["net_expect"]);
		const ctx = makeCtx(ws, makeFakeExec(() => ({ code: 0, stdout: "", stderr: "", timedOut: false, notFound: false })).exec);

		const iperfResult: NetIperfResult = {
			kind: "iperf",
			id: "iperf-1",
			client: "srvA",
			server: "srvB",
			protocol: "tcp",
			durationSec: 2,
			totalGbps: 94.7,
			intervals: [],
			streams: [],
			retransmits: 1,
			raw: {},
		};
		const passRes = await netExpect!.run({
			result: JSON.stringify(iperfResult),
			rules: "throughput >= 90 Gbit/s",
		}, ctx);
		expect(passRes.ok).toBe(true);
		expect(passRes.text).toContain("PASS");

		const failRes = await netExpect!.run({
			result: JSON.stringify(iperfResult),
			rules: "throughput >= 90 Gbit/s\nretransmits == 0",
		}, ctx);
		expect(failRes.ok).toBe(false);
		expect(failRes.text).toContain("retransmits == 0");
		expect(failRes.text).toContain("1");
		const expectData = failRes.netResult as NetExpectResult;
		expect(expectData.passed).toBe(false);

		const captureResult: NetCaptureResult = {
			kind: "capture",
			id: "capture-1",
			host: "srvB",
			iface: "ens1f0np0",
			filter: "",
			seconds: 5,
			snaplen: 128,
			pcapPath: "/tmp/a.pcap",
			packets: 2,
			bytes: 3028,
			flows: [{ src: "10.0.0.1", dst: "10.0.0.2", proto: "TCP", sport: 44120, dport: 5201, vlan: 100, packets: 2, bytes: 3028 }],
			ratePer100ms: [],
			reordering: 0,
			malformed: 0,
		};
		const flowCheck = await netExpect!.run({
			result: JSON.stringify(captureResult),
			rules: "flow 10.0.0.1 vlan == 100\nflow 10.0.0.9 count == 0",
		}, ctx);
		expect(flowCheck.ok).toBe(true);

		const countersResult: NetCountersResult = {
			kind: "counters",
			id: "counters-1",
			hosts: ["srvA"],
			ifaces: ["ens1f0np0"],
			action: "stop",
			changes: [{ host: "srvA", iface: "ens1f0np0", name: "rx_out_of_buffer", before: 0, after: 14, delta: 14, ratePerSec: 7, priority: true }],
		};
		const ctrFail = await netExpect!.run({
			result: JSON.stringify(countersResult),
			rules: "counter rx_out_of_buffer delta == 0",
		}, ctx);
		expect(ctrFail.ok).toBe(false);
		expect(ctrFail.text).toContain("14");
	});

	it("adds net_* tools to dpu and fpga agents off by default under Built-in / network subgroup", async () => {
		const dpu = await readAgentDetail("agents", "dpu");
		const fpga = await readAgentDetail("agents", "fpga");
		for (const name of ["net_iperf", "net_counters", "net_capture", "net_latency", "net_expect"]) {
			const dpuTool = dpu.tools.find((t) => t.name === name);
			const fpgaTool = fpga.tools.find((t) => t.name === name);
			expect(dpuTool).toBeDefined();
			expect(dpuTool!.enabled).toBe(false);
			expect(dpuTool!.group).toBe("built-in");
			expect(dpuTool!.subgroup).toBe("network");
			expect(fpgaTool).toBeDefined();
			expect(fpgaTool!.enabled).toBe(false);
		}
	});
});
