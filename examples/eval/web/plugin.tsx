import { registerEval } from "../../../web/src/eval-plugin.ts";
import { EvalPanel } from "./EvalPanel.tsx";
import { ResultsScreen } from "./results/ResultsScreen.tsx";

registerEval({ ResultsScreen, EvalPanel });
