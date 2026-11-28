import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const DEFAULT_STATE = { width: 1280, height: 840 };

export function loadWindowState(file) {
	try {
		const raw = JSON.parse(readFileSync(file, "utf8"));
		if (typeof raw?.width === "number" && typeof raw?.height === "number") {
			return {
				width: Math.max(400, raw.width),
				height: Math.max(300, raw.height),
				...(typeof raw.x === "number" && typeof raw.y === "number" ? { x: raw.x, y: raw.y } : {}),
				...(raw.isMaximized === true ? { isMaximized: true } : {}),
			};
		}
	} catch {
		// Missing or unreadable window state falls back to default bounds.
	}
	return { ...DEFAULT_STATE };
}

export function saveWindowState(file, state) {
	mkdirSync(path.dirname(file), { recursive: true });
	writeFileSync(file, JSON.stringify(state, null, "\t") + "\n", "utf8");
}
