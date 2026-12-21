import { growsForward, isSidebar, panelWidth, panels, SIDEBAR_SNAP_WIDTH } from "./panels.ts";

export function panelSize(panel: keyof typeof panels, value: number | string | null, delta = 0, growsWithDelta = growsForward.has(panel)): number {
	const width = isSidebar(panel) && delta !== 0 && typeof value === "number" && Number.isFinite(value) && value >= 0
		? value
		: Number(panelWidth(panel, value));
	const next = width + (growsWithDelta ? delta : -delta);
	if (isSidebar(panel) && next <= (width === 0 ? 8 : SIDEBAR_SNAP_WIDTH)) return 0;
	return Number(panelWidth(panel, next));
}

/** The remembered session, if it still exists and, when factory is given, matches the FPGA Factory choice (REL3-F). */
export function rememberedSession(sessions: { id: string; factory?: boolean }[], id: string | null, factory?: boolean): string | null {
	return sessions.some((session) => session.id === id && (factory === undefined || Boolean(session.factory) === factory)) ? id : null;
}
