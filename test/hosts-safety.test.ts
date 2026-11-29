import { describe, expect, it } from "vitest";
import { classifyHostCommand } from "../src/tools/hosts/safety.ts";

describe("classifyHostCommand", () => {
	it("allows measurement commands without asking", () => {
		const allowed = [
			"iperf3 -c 10.0.0.2 -J -t 10",
			"ping -c 4 10.0.0.2",
			"ping -n 3 127.0.0.1",
			"sockperf pp -i 10.0.0.2 -t 5",
			"tcpdump -i eth0 -c 100 -w /tmp/cap.pcap",
			"tshark -r /tmp/cap.pcap -T fields -e ip.src",
			"ethtool -S eth0",
			"ethtool -i eth0",
			"ip -s link",
			"ip -s link show eth0",
			"ip addr",
			"ip addr show eth0",
			"ip route",
			"ip route show",
			"cat /proc/net/dev",
			"ls -la /sys/class/net",
			"ps aux",
			"uptime",
			"nproc",
			"free -m",
			"cat /sys/class/net/eth0/statistics/rx_bytes",
			"head -n 1 /sys/class/net/eth0/statistics/tx_packets",
		];
		for (const cmd of allowed) {
			expect(classifyHostCommand(cmd), cmd).toEqual({ decision: "allow" });
		}
	});

	it("unwraps ip netns exec <ns> <cmd> to the inner command", () => {
		expect(classifyHostCommand("ip netns exec ns1 iperf3 -s")).toEqual({ decision: "allow" });
		expect(classifyHostCommand("ip netns exec ns1 ./my_doca_app").decision).toBe("ask");
		expect(classifyHostCommand("ip netns exec ns1 reboot").decision).toBe("deny");
	});

	it("allows commands matching the host allow list", () => {
		const host = { allow: ["doca_flow", "ethtool -K"] };
		expect(classifyHostCommand("doca_flow --port 0", host)).toEqual({ decision: "allow" });
		expect(classifyHostCommand("ethtool -K eth0 gro off", host)).toEqual({ decision: "allow" });
		expect(classifyHostCommand("ethtool -G eth0 rx 4096", host).decision).toBe("ask");
	});

	it("asks for non-measurement commands, sudo, and output redirections", () => {
		for (const cmd of [
			"./build/doca_app",
			"ip addr add 10.0.0.1/24 dev eth0",
			"ip link set eth0 up",
			"ethtool -s eth0 speed 10000",
			"sudo tcpdump -i eth0",
			"cat /etc/hosts > /tmp/out.txt",
		]) {
			expect(classifyHostCommand(cmd).decision, cmd).toBe("ask");
		}
	});

	it("always refuses dangerous commands, even with host allow or sudo", () => {
		const host = { allow: ["reboot", "sudo", "bash"] };
		const denied = [
			"reboot",
			"/sbin/reboot",
			"shutdown -h now",
			"poweroff",
			"halt",
			"init 0",
			"init 6",
			"systemctl reboot",
			"systemctl --force poweroff",
			"systemctl halt",
			"echo 1 > /sys/bus/pci/devices/0000:03:00.0/reset",
			"echo 1 > /sys/bus/pci/devices/0000:03:00.0/remove",
			"tee /sys/bus/pci/devices/0000:03:00.0/reset",
			"sudo reboot",
			"sudo bash -c 'poweroff'",
		];
		for (const cmd of denied) {
			expect(classifyHostCommand(cmd, host).decision, cmd).toBe("deny");
		}
	});

	it("parses pipes, ;, &&, ||, $( ), backticks, bash -c, sh -c across every part", () => {
		expect(classifyHostCommand("ethtool -S eth0 | cat")).toEqual({ decision: "allow" });
		expect(classifyHostCommand("uptime && nproc; free -m || ps")).toEqual({ decision: "allow" });
		expect(classifyHostCommand("ethtool -S eth0 && ./app").decision).toBe("ask");
		expect(classifyHostCommand("ping -c 1 1.2.3.4; reboot").decision).toBe("deny");
		expect(classifyHostCommand("ping -c 1 1.2.3.4 && shutdown -r now").decision).toBe("deny");
		expect(classifyHostCommand("ping -c 1 $(reboot)").decision).toBe("deny");
		expect(classifyHostCommand("ping -c 1 `poweroff`").decision).toBe("deny");
		expect(classifyHostCommand("bash -c 'iperf3 -s && ping -c 1 127.0.0.1'")).toEqual({ decision: "allow" });
		expect(classifyHostCommand("sh -c 'echo 1 > /sys/bus/pci/devices/0000:01:00.0/reset'").decision).toBe("deny");
		expect(classifyHostCommand("bash -c './my_app'").decision).toBe("ask");
	});

	it("requires asking for every command (except denied) when askRemote is enabled", () => {
		expect(classifyHostCommand("iperf3 -s", undefined, { askRemote: true }).decision).toBe("ask");
		expect(classifyHostCommand("reboot", undefined, { askRemote: true }).decision).toBe("deny");
	});
});
