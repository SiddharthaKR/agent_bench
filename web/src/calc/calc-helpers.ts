import type { TreeNode } from "../../../src/shared/api.ts";

export function parseFiniteNumber(raw: string, label: string): number {
	const trimmed = raw.trim();
	if (!trimmed) throw new Error(`${label} is required.`);
	const n = Number(trimmed);
	if (!Number.isFinite(n)) throw new Error(`${label} must be a number.`);
	return n;
}

export function parseIntInRange(raw: string, label: string, min: number, max: number): number {
	const n = parseFiniteNumber(raw, label);
	if (!Number.isInteger(n)) throw new Error(`${label} must be an integer.`);
	if (n < min || n > max) throw new Error(`${label} must be between ${min} and ${max}.`);
	return n;
}

export function parseCsvHeaders(csvText: string): string[] {
	const firstLine = csvText.replace(/\r\n?/g, "\n").split("\n").find((l) => l.trim() !== "");
	if (!firstLine) return [];
	return firstLine.split(",").map((h) => h.trim()).filter(Boolean);
}

export function parseColumnList(raw: string): string[] {
	return raw.split(",").map((c) => c.trim()).filter(Boolean);
}

export function flattenTreeFiles(nodes: TreeNode[]): string[] {
	const files: string[] = [];
	const walk = (list: TreeNode[]) => {
		for (const node of list) {
			if (node.children) walk(node.children);
			else files.push(node.path);
		}
	};
	walk(nodes);
	return files.sort((a, b) => {
		const aCsv = /\.csv$/i.test(a) ? 0 : 1;
		const bCsv = /\.csv$/i.test(b) ? 0 : 1;
		return aCsv - bCsv || a.localeCompare(b);
	});
}
