export interface WindowState {
	x?: number;
	y?: number;
	width: number;
	height: number;
	isMaximized?: boolean;
}

export function loadWindowState(file: string): WindowState;
export function saveWindowState(file: string, state: WindowState): void;
