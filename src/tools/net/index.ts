export { netCapture } from "./capture.ts";
export { netCounters } from "./counters.ts";
export { netExpect } from "./expect.ts";
export { netIperf } from "./iperf.ts";
export { netLatency } from "./latency.ts";

import { netCapture } from "./capture.ts";
import { netCounters } from "./counters.ts";
import { netExpect } from "./expect.ts";
import { netIperf } from "./iperf.ts";
import { netLatency } from "./latency.ts";

export const netTools = [
	netIperf,
	netCounters,
	netCapture,
	netLatency,
	netExpect,
];
