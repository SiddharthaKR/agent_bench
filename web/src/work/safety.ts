export type SessionMode = "act" | "plan";
export type RestoreTarget = "files" | "chat" | "both";

export interface CheckpointFile {
	path: string;
	existed: boolean;
	notRestorable?: boolean;
}

export interface CheckpointInfo {
	turn: number;
	time: string;
	message: string;
	files: CheckpointFile[];
}

export interface WalkthroughItem {
	type: "walkthrough";
	id: string;
	branch?: string;
	files: { path: string; added: number; removed: number }[];
	checks: { tool: string; target: string; passed: boolean; error?: string; ranBeforeLastEdit?: boolean; editedAfter?: string }[];
	modelCalls: number;
	toolCalls: number;
	seconds: number;
	tokensPerSec?: number;
}

export function filesAffectedFromTurn(
	checkpoints: readonly CheckpointInfo[],
	turn: number,
): { restorable: string[]; notRestorable: string[] } {
	const restorable: string[] = [];
	const notRestorable: string[] = [];
	for (const cp of checkpoints) {
		if (cp.turn < turn) continue;
		for (const file of cp.files) {
			if (file.notRestorable) {
				if (!notRestorable.includes(file.path)) notRestorable.push(file.path);
			} else if (!restorable.includes(file.path)) {
				restorable.push(file.path);
			}
		}
	}
	return { restorable, notRestorable };
}

export async function approvePlan(
	setMode: (mode: SessionMode) => Promise<void>,
	send: (text: string) => Promise<void>,
): Promise<void> {
	await setMode("act");
	await send("Carry out the approved plan above.");
}
