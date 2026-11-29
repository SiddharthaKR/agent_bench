import type { EvalWebPlugin } from "../../../web/src/eval-plugin.ts";
import { EvalPanel } from "./EvalPanel.tsx";
import { ResultsScreen } from "./results/ResultsScreen.tsx";
import { EvalsScreen } from "./EvalsScreen.tsx";

/** Picked up by web/src/eval-plugin.ts at build time. */
export const evalPlugin: EvalWebPlugin = { EvalsScreen, ResultsScreen, EvalPanel };
