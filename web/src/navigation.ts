export type View = "work" | "workflows" | "trace" | "agents" | "evals" | "calc" | "help";

export function initialView(saved: string, lab: boolean, evalLoaded: boolean): View {
	if (saved === "results" || saved === "evals") return lab && evalLoaded ? "evals" : "work";
	return saved === "workflows" || saved === "trace" || saved === "agents" || saved === "calc" || saved === "help" ? saved : "work";
}
