export const panels = {
	tree: { min: 160, max: 480, initial: 220 },
	chat: { min: 300, max: 720, initial: 380 },
	bottom: { min: 120, max: 600, initial: 280 },
};

export function panelWidth(panel: keyof typeof panels, value: string | number | null): string {
	const { min, max, initial } = panels[panel];
	const n = value === null || String(value).trim() === "" ? initial : Number(value);
	return String(Number.isFinite(n) ? Math.max(min, Math.min(max, Math.round(n))) : initial);
}
