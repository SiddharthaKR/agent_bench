import { growsForward, panelWidth, panels } from "./panels.ts";

export function panelSize(panel: keyof typeof panels, value: number | string | null, delta = 0): number {
	const width = Number(panelWidth(panel, value));
	return Number(panelWidth(panel, width + (growsForward.has(panel) ? delta : -delta)));
}

export function rememberedSession(sessions: { id: string }[], id: string | null): string | null {
	return sessions.some((session) => session.id === id) ? id : null;
}
