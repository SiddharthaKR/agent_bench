import { configDefaults, defineConfig } from "vitest/config";

// shareable-harness-v1 runs its own `node --test` suite; .build/ holds generated copies.
export default defineConfig({
	test: { exclude: [...configDefaults.exclude, "shareable-harness-v1/**", ".build/**"] },
});
