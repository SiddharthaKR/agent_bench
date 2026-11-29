# Network test examples

Optional workflows and a DPU skill for multi-server DOCA Flow testing and single-server namespace loopback testing. Deleting `examples/network/` never breaks the app, its build, or its tests.

## Workflows

- **`doca-flow-test.json` (`DOCA Flow test`):** Starts `net_counters` on `sender` and `receiver`, starts a capped `tcpdump` capture on `receiver`, starts the DOCA app on `dpu` (`host_start` with `ready`), runs `net_iperf` from `sender` to `receiver` for `seconds`, stops the app and capture, stops `net_counters`, digests the capture with `tshark`, and checks `net_expect`. If `net_expect` fails, the `dpu` agent reads the results with the `doca-flow-test` skill, fixes the app, and loops back to starting the DOCA app (at most 2 rounds). Every started process is stopped when the workflow ends, including on failure.
- **`one-server-netns.json` (`One-server netns loopback test`):** Tests two cabled ports on one server by placing `iface_b` into network namespace `ns`, running `iperf3` across the wire between `iface_a` and `iface_b`, checking `net_counters` and `net_expect`, and removing `ns`. Setup and cleanup (`ip netns add`, `ip link set`, `ip netns del`) are not measurement commands, so they ask the user for approval first (N1 safety).

## Host configuration (`config.local.json`)

Add `hosts` entries pointing to SSH aliases in `~/.ssh/config` (omit `ssh` to run locally on the Agent Bench host):

```json
{
	"hosts": {
		"sender": { "ssh": "lab-sender", "role": "traffic generator" },
		"receiver": { "ssh": "lab-receiver", "role": "traffic sink" },
		"dpu": { "ssh": "lab-bf3", "role": "BlueField DPU" }
	}
}
```

Ensure the `dpu` agent has the `host_*` and `net_*` tools enabled, and copy `doca-flow-test.md` to `agents/dpu/skills/` and the workflow JSON files to `workflows/`.

## Variables

**`doca-flow-test.json`:** `sender`, `receiver`, `dpu`, `iface`, `app_cmd`, `app_ready`, `seconds` (default `10`), `expect` (e.g. `throughput >= 90 Gbit/s; loss < 0.1 %`).

**`one-server-netns.json`:** `server`, `iface_a`, `iface_b`, `ns`, `ip_a`, `ip_b`, `target`, `seconds` (default `10`), `expect`.

## Reading the results card, Save run, and Compare

- **Results card:** Shows throughput-over-time intervals and total Gbit/s (plus TCP retransmits or UDP jitter/loss), changed interface counters with drops/errors first, the capture flow table, and `net_expect` rule verdicts.
- **Save run:** Click **Save run** on a card to write `net-results/<name>.json` in the project folder. Opening a saved file renders the same graph view.
- **Compare:** Open a saved run and click **Compare with…** to pick a second saved run for side-by-side bars, overlaid throughput lines, and numeric deltas.

## Restoring a deleted example

See [the examples restore guide](../README.md#restore-a-deleted-example-or-workflow).
