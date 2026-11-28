import { useRef, useState } from "react";
import { panelSize } from "./preferences.ts";
import { panelWidth, panels } from "./panels.ts";

export function usePanel(panel: keyof typeof panels) {
	const key = "ab.panel." + panel;
	const [width, setWidth] = useState(() => {
		try { return panelWidth(panel, localStorage.getItem(key)); }
		catch { return panelWidth(panel, null); }
	});
	function resize(value: number | null) {
		const next = panelWidth(panel, value);
		setWidth(next);
		try { localStorage.setItem(key, next); } catch { /* Storage may be disabled. */ }
	}
	return { panel, width: Number(width), resize };
}

export function Separator({ panel, width, resize }: ReturnType<typeof usePanel>) {
	const drag = useRef<{ x: number; width: number } | null>(null);
	return <div className="work-separator" role="separator" tabIndex={0} aria-orientation="vertical"
		aria-label={panel === "tree" ? "File tree width" : "Agent panel width"}
		aria-valuemin={panels[panel].min} aria-valuemax={panels[panel].max} aria-valuenow={width}
		onPointerDown={(event) => {
			if (!event.isPrimary || event.button !== 0) return;
			event.currentTarget.setPointerCapture(event.pointerId);
			drag.current = { x: event.clientX, width };
		}}
		onPointerMove={(event) => {
			if (drag.current && event.currentTarget.hasPointerCapture(event.pointerId))
				resize(panelSize(panel, drag.current.width, event.clientX - drag.current.x));
		}}
		onLostPointerCapture={() => { drag.current = null; }}
		onDoubleClick={() => resize(null)}
		onKeyDown={(event) => {
			if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
			event.preventDefault();
			resize(panelSize(panel, width, event.key === "ArrowRight" ? 16 : -16));
		}} />;
}
