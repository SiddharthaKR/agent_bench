import { useRef, useState } from "react";
import { panelSize } from "./preferences.ts";
import { isSidebar, panelWidth, panels } from "./panels.ts";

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

/** `folded`/`onUnfold`: a folded section keeps its handle; dragging it (or a key press) opens the section. */
export function Separator({ panel, width, resize, followsPanel, controls, folded, onUnfold }: ReturnType<typeof usePanel> & { followsPanel?: boolean; controls?: string; folded?: boolean; onUnfold?: () => void }) {
	const drag = useRef<{ pos: number; size: number } | null>(null);
	const horizontal = panel !== "tree" && panel !== "chat";
	const collapsible = isSidebar(panel);
	const collapsed = collapsible && width === 0;
	const label = {
		tree: "File tree width",
		chat: "Agent panel width",
		bottom: "Bottom panel height",
		commands: "Project commands height",
		changes: "Changes height",
		repoMap: "Repo map height",
	}[panel];
	return <div className={`work-separator${horizontal ? " work-separator-horizontal" : ""}${collapsed ? " work-separator-collapsed" : ""}`}
		role="separator" tabIndex={0} aria-orientation={horizontal ? "horizontal" : "vertical"}
		aria-label={label}
		aria-controls={controls}
		aria-valuemin={collapsible ? 0 : panels[panel].min} aria-valuemax={panels[panel].max} aria-valuenow={width}
		aria-valuetext={collapsed ? "Collapsed. Drag or press Enter to open." : undefined}
		title={collapsed || folded ? "Click or drag to open" : undefined}
		onPointerDown={(event) => {
			if (!event.isPrimary || event.button !== 0) return;
			event.currentTarget.setPointerCapture(event.pointerId);
			const controlled = controls ? event.currentTarget.ownerDocument.getElementById(controls) : null;
			const rect = controlled?.getBoundingClientRect();
			// Start from the size on screen: a folded section is only its header, and CSS may cap a section below its saved size.
			drag.current = { pos: horizontal ? event.clientY : event.clientX, size: rect ? (horizontal ? rect.height : rect.width) : width };
			if (folded) onUnfold?.();
		}}
		onPointerMove={(event) => {
			if (!drag.current || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
			const current = horizontal ? event.clientY : event.clientX;
			resize(panelSize(panel, drag.current.size, current - drag.current.pos, followsPanel));
		}}
		onLostPointerCapture={() => { drag.current = null; }}
		onPointerUp={(event) => {
			if (collapsed && drag.current?.size === 0 && Math.abs(event.clientX - drag.current.pos) < 4) resize(null);
		}}
		onDoubleClick={() => resize(null)}
		onKeyDown={(event) => {
			if (folded && ["Enter", " ", "ArrowUp", "ArrowDown"].includes(event.key)) {
				event.preventDefault();
				onUnfold?.();
				return;
			}
			if (collapsed && (event.key === "Enter" || event.key === " ")) {
				event.preventDefault();
				resize(null);
				return;
			}
			const keys = horizontal ? ["ArrowUp", "ArrowDown"] : ["ArrowLeft", "ArrowRight"];
			if (!keys.includes(event.key)) return;
			event.preventDefault();
			const grows = panel === "tree" ? event.key === "ArrowRight" : event.key === "ArrowLeft";
			if (collapsible && !grows && width <= panels[panel].min) {
				resize(0);
				return;
			}
			const delta = event.key === "ArrowRight" || event.key === "ArrowDown" ? 16 : -16;
			resize(panelSize(panel, width, delta, followsPanel));
		}}>{collapsed && <span aria-hidden="true">{panel === "tree" ? "›" : "‹"}</span>}</div>;
}
