/// <reference types="vite/client" />
import type { ComponentType } from "react";
import type { Workflow } from "../../src/shared/api.ts";
import type { RunView } from "./workflows/logic.ts";

export interface EvalPanelProps {
	workflow: Workflow;
	server: string;
	busy: boolean;
	/** Shows one problem's live run in the step cards and graph; undefined gives them back. */
	show: (view: RunView | undefined) => void;
}

export interface EvalWebPlugin {
	ResultsScreen: ComponentType;
	EvalPanel: ComponentType<EvalPanelProps>;
}

let registered: EvalWebPlugin | null = null;

export function registerEval(plugin: EvalWebPlugin): void {
	registered = plugin;
}

// Vite resolves this at build time; when examples/eval/ is absent it matches nothing and builds cleanly.
import.meta.glob("../../examples/eval/web/plugin.tsx", { eager: true });

export function getEvalPlugin(): EvalWebPlugin | null {
	return registered;
}
