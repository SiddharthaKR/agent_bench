import type { EvalWebPlugin } from "../../../web/src/eval-plugin.ts";
import { EvalPanel } from "./EvalPanel.tsx";
import { ResultsScreen } from "./results/ResultsScreen.tsx";

/** Picked up by web/src/eval-plugin.ts at build time. */
export const evalPlugin: EvalWebPlugin = { ResultsScreen, EvalPanel };
