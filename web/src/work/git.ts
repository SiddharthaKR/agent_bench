export type DiffLineKind = "add" | "del" | "hunk" | "meta" | "context";

export interface ClassifiedDiffLine {
	kind: DiffLineKind;
	text: string;
}

export interface GitChangedFile {
	path: string;
	kind: "M" | "A" | "D" | "?";
	added: number;
	removed: number;
}

export type GitStatusResponse =
	| { repo: false }
	| { repo: true; branch: string; files: GitChangedFile[] };

export function classifyDiffLine(line: string): ClassifiedDiffLine {
	if (line.startsWith("+++") || line.startsWith("---") || line.startsWith("diff ") || line.startsWith("index ")) {
		return { kind: "meta", text: line };
	}
	if (line.startsWith("@@")) {
		return { kind: "hunk", text: line };
	}
	if (line.startsWith("+")) {
		return { kind: "add", text: line };
	}
	if (line.startsWith("-")) {
		return { kind: "del", text: line };
	}
	return { kind: "context", text: line };
}

export function parseUnifiedDiff(diff: string): ClassifiedDiffLine[] {
	if (!diff) return [];
	const lines = diff.replace(/\r\n/g, "\n").split("\n");
	if (lines.at(-1) === "") lines.pop();
	return lines.map(classifyDiffLine);
}

export async function fetchGitStatus(folder: string): Promise<GitStatusResponse> {
	const response = await fetch(`/api/git/status?${new URLSearchParams({ folder }).toString()}`);
	const data = (await response.json().catch(() => ({}))) as GitStatusResponse & { error?: string };
	if (!response.ok) throw new Error(data.error ?? "Failed to read git status.");
	return data;
}

export async function fetchGitDiff(folder: string, filePath: string): Promise<{ path: string; diff: string }> {
	const response = await fetch(`/api/git/diff?${new URLSearchParams({ folder, path: filePath }).toString()}`);
	const data = (await response.json().catch(() => ({}))) as { path: string; diff: string; error?: string };
	if (!response.ok) throw new Error(data.error ?? "Failed to read git diff.");
	return data;
}
