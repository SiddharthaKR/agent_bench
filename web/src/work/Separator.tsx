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
	const drag = useRef<{ pos: number; size: number } | null>(null);
	const horizontal = panel !== "tree" && panel !== "chat";
	const label = {
		tree: "File tree width",
		chat: "Agent panel width",
		bottom: "Bottom panel height",
		commands: "Project commands height",
		changes: "Changes height",
		repoMap: "Repo map height",
	}[panel];
	return <div className={`work-separator ${horizontal ? "work-separator-horizontal" : ""}`}
		role="separator" tabIndex={0} aria-orientation={horizontal ? "horizontal" : "vertical"}
		aria-label={label}
		aria-valuemin={panels[panel].min} aria-valuemax={panels[panel].max} aria-valuenow={width}
		onPointerDown={(event) => {
			if (!event.isPrimary || event.button !== 0) return;
			event.currentTarget.setPointerCapture(event.pointerId);
			drag.current = { pos: horizontal ? event.clientY : event.clientX, size: width };
		}}
		onPointerMove={(event) => {
			if (!drag.current || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
			const current = horizontal ? event.clientY : event.clientX;
			resize(panelSize(panel, drag.current.size, current - drag.current.pos));
		}}
		onLostPointerCapture={() => { drag.current = null; }}
		onDoubleClick={() => resize(null)}
		onKeyDown={(event) => {
			const keys = horizontal ? ["ArrowUp", "ArrowDown"] : ["ArrowLeft", "ArrowRight"];
			if (!keys.includes(event.key)) return;
			event.preventDefault();
			const delta = event.key === "ArrowRight" || event.key === "ArrowDown" ? 16 : -16;
			resize(panelSize(panel, width, delta));
		}} />;
}
