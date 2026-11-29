---
name: doca-flow-test
description: Interpreting network results cards and diagnosing common DOCA Flow failures during automated test rounds.
always: false
---
## Reading the results card

- **iperf3:** Check `totalGbps` and the per-interval throughput line for drops or stalls. For TCP, check `retransmits` (high retransmits point to packet loss or reordering). For UDP, check `lostPercent` and `jitterMs`.
- **Counters (`net_counters`):** Changed counters appear with drops and errors first. Compare `before`, `after`, and `delta` on both `sender` and `receiver` interfaces.
- **Capture (`net_capture` / `tshark`):** Check the flow table (5-tuple, `vlan`, `tunnel` VNI, and `inner` headers) to verify packets carry the expected encapsulation or VLAN tags, and check malformed/reordered counts.
- **Expectations (`net_expect`):** Each rule reports expected vs observed. Fix the specific failing metric rather than guessing.

## Common DOCA Flow failure patterns

- **Rule not matching (flow counters zero):** Traffic misses the offload pipe and falls through to the default/miss path or software RSS. Check match fields, masks, byte order, and pipe entry priority.
- **Wrong VLAN or encap action:** Capture digest shows missing, double-tagged, or wrong VLAN IDs / VXLAN / GENEVE outer headers. Verify `encap`/`decap` action descriptors and outer-header templates.
- **Hairpin queue misconfig:** Packets enter the port but never egress on the peer/wire. Check that hairpin queues are configured, bound in pairs, and match the port IDs used by `doca_flow_pipe_create`.
- **Drops on `rx_out_of_buffer`:** `net_counters` shows `rx_out_of_buffer` rising on the NIC or DPU representor. Increase RX descriptor/mbuf pool size, or check why traffic is hitting slow software queues instead of hardware offload.

## Round discipline

- Change **one thing per round** so the next measurement isolates the effect of your edit.
- Inspect `host_logs` for `doca-app` before editing, rebuild if needed, and verify the app prints its `app_ready` line via `host_start`.
