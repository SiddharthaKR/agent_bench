import { readFileSync } from "node:fs";

export * from "./impl-gates.mjs";
export type * from "./impl-gates.d.mts";

/**
 * The implementation gate driver is the shared source file, copied into the workspace as checks/impl_gate.mjs. It has no imports
 * from the harness, so the unit tests, the harness and the frozen workspace copy all run the same rules.
 */
export const implGateSource = (): string => readFileSync(new URL("./impl-gates.mjs", import.meta.url), "utf8");
