import { growsForward, isSidebar, panelWidth, panels, SIDEBAR_SNAP_WIDTH } from "./panels.ts";

export function panelSize(panel: keyof typeof panels, value: number | string | null, delta = 0, growsWithDelta = growsForward.has(panel)): number {
	const width = isSidebar(panel) && delta !== 0 && typeof value === "number" && Number.isFinite(value) && value >= 0
		? value
		: Number(panelWidth(panel, value));
	const next = width + (growsWithDelta ? delta : -delta);
	if (isSidebar(panel) && next <= (width === 0 ? 8 : SIDEBAR_SNAP_WIDTH)) return 0;
	return Number(panelWidth(panel, next));
}

export function rememberedSession(sessions: { id: string }[], id: string | null): string | null {
	return sessions.some((session) => session.id === id) ? id : null;
}
