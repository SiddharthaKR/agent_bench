import { configDefaults, defineConfig } from "vitest/config";

// Real Vivado and Vitis builds run only when asked for, and then one test file at a time.
const slow = process.env.RUN_SLOW_TESTS === "1";

// Only this checkout's own tests: runs/, .r3-*, .claude/ and .build/ hold whole repository copies with the same tests,
// and shareable-harness-v1 runs its own `node --test` suite. A new test folder must be added here.
// GP1d: findVivado also searches the standard install folders; unit tests keep that off so none finds (or starts) the
// installed Vivado. Tests of the search switch it on themselves. An empty VIVADO_BIN does the same for the factory's
// generated check script, which has its own search.
export default defineConfig({
	test: {
		include: ["test", "examples/eval/test", "web/src"].map((dir) => `${dir}/**/*.{test,spec}.?(c|m)[jt]s?(x)`),
		exclude: configDefaults.exclude,
		globalSetup: ["./scripts/test-temp.mjs"],
		// Many tests start Icarus, Python or a server of their own; one worker per core exhausts a laptop's memory.
		minWorkers: 1,
		maxWorkers: 6,
		fileParallelism: !slow,
		env: { AGENT_BENCH_VIVADO_SEARCH: "off", ...(slow ? {} : { VIVADO_BIN: "" }) },
	},
});
