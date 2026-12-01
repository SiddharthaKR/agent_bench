/// <reference types="vite/client" />
import type { ComponentType } from "react";
import type { Workflow } from "../../src/shared/api.ts";
import type { RunView } from "./workflows/logic.ts";

export interface EvalPanelProps {
	workflow: Workflow;
	server: string;
	model: string;
	busy: boolean;
	/** Shows one problem's live run in the step cards and graph; undefined gives them back. */
	show: (view: RunView | undefined) => void;
}

export interface EvalWebPlugin {
	EvalsScreen: ComponentType<{ server: string; model: string }>;
	ResultsScreen: ComponentType;
	EvalPanel: ComponentType<EvalPanelProps>;
}

// Vite resolves this at build time; when examples/eval/ is absent it matches nothing and builds cleanly.
// The plug-in only exports a value (no call back into this file), so there is no import cycle to run out of order.
const found = import.meta.glob<EvalWebPlugin>("../../examples/eval/web/plugin.tsx", { eager: true, import: "evalPlugin" });

export function getEvalPlugin(): EvalWebPlugin | null {
	return Object.values(found)[0] ?? null;
}

