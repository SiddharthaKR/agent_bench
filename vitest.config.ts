import { configDefaults, defineConfig } from "vitest/config";

// shareable-harness-v1 runs its own `node --test` suite; .build/ holds generated copies.
// GP1d: findVivado also searches the standard install folders; unit tests keep that off so none finds (or starts) the
// installed Vivado. Tests of the search switch it on themselves.
export default defineConfig({
	test: { exclude: [...configDefaults.exclude, "shareable-harness-v1/**", ".build/**"], env: { AGENT_BENCH_VIVADO_SEARCH: "off" } },
});
