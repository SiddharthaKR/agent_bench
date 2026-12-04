// Sizes in px for the Work screen's resizable panels. There is no small maximum: a panel may be dragged
// to the window edge, and the CSS keeps the neighbouring panels from vanishing.
const NO_LIMIT = 10000;
export const SIDEBAR_SNAP_WIDTH = 24;

export const panels = {
	tree: { min: 160, max: NO_LIMIT, initial: 220 },
	chat: { min: 300, max: NO_LIMIT, initial: 380 },
	bottom: { min: 120, max: NO_LIMIT, initial: 280 },
	commands: { min: 60, max: NO_LIMIT, initial: 160 },
	changes: { min: 60, max: NO_LIMIT, initial: 180 },
	repoMap: { min: 60, max: NO_LIMIT, initial: 220 },
};

/** Panels that sit before their drag handle grow when it moves right/down; the others when it moves left/up. */
export const growsForward: ReadonlySet<keyof typeof panels> = new Set(["tree", "commands"]);

export function isSidebar(panel: keyof typeof panels): boolean {
	return panel === "tree" || panel === "chat";
}

export function panelWidth(panel: keyof typeof panels, value: string | number | null): string {
	const { min, max, initial } = panels[panel];
	const n = value === null || String(value).trim() === "" ? initial : Number(value);
	if (isSidebar(panel) && n === 0) return "0";
	return String(Number.isFinite(n) ? Math.max(min, Math.min(max, Math.round(n))) : initial);
}
