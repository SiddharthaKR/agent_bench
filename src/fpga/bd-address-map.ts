import { readFile } from "node:fs/promises";
import { join } from "node:path";

export interface AddressSegment {
	space: string;
	segment: string;
	base: string;
	range: string;
}

export interface MovedSegment {
	space: string;
	segment: string;
	oldBase: string;
	oldRange: string;
	newBase: string;
	newRange: string;
}

export interface AddressMapDiff {
	hasChanges: boolean;
	added: AddressSegment[];
	removed: AddressSegment[];
	moved: MovedSegment[];
}

function normalizeHex(value: string): string {
	const trimmed = value.trim().toLowerCase();
	if (/^0x[0-9a-f]+$/.test(trimmed)) return trimmed;
	if (/^[0-9a-f]+$/.test(trimmed)) return `0x${trimmed}`;
	return trimmed;
}

function compareSegments(a: AddressSegment, b: AddressSegment): number {
	return a.space.localeCompare(b.space)
		|| a.segment.localeCompare(b.segment)
		|| a.base.localeCompare(b.base)
		|| a.range.localeCompare(b.range);
}

/** Parse a BD address map JSON (or whitespace/tab-separated lines) in stable sorted order. */
export function parseAddressMap(raw: string): AddressSegment[] {
	const trimmed = raw.trim();
	if (!trimmed) return [];
	let list: unknown[];
	if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
		const parsed = JSON.parse(trimmed) as unknown;
		if (Array.isArray(parsed)) {
			list = parsed;
		} else if (parsed && typeof parsed === "object" && Array.isArray((parsed as Record<string, unknown>).segments)) {
			list = (parsed as Record<string, unknown>).segments as unknown[];
		} else {
			throw new Error("BD address map JSON must be an array or an object with a \"segments\" array.");
		}
	} else {
		list = trimmed
			.split(/\r?\n/)
			.map((line) => line.trim())
			.filter((line) => line && !line.startsWith("#"))
			.map((line) => {
				const parts = line.split(/\s+/);
				return parts.length >= 4 ? { space: parts[0], segment: parts[1], base: parts[2], range: parts[3] } : null;
			})
			.filter(Boolean);
	}

	const segments: AddressSegment[] = [];
	for (const entry of list) {
		if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
		const item = entry as Record<string, unknown>;
		const space = typeof item.space === "string" ? item.space.trim() : "";
		const segment = typeof item.segment === "string" ? item.segment.trim() : "";
		const base = typeof item.base === "string" ? normalizeHex(item.base) : "";
		const range = typeof item.range === "string" ? normalizeHex(item.range) : "";
		if (!space || !segment || !base || !range) continue;
		segments.push({ space, segment, base, range });
	}
	return segments.sort(compareSegments);
}

function segKey(s: AddressSegment): string {
	return `${s.space}\0${s.segment}`;
}

/** Diff a current BD address map against an accepted baseline map. */
export function diffAddressMaps(accepted: readonly AddressSegment[], current: readonly AddressSegment[]): AddressMapDiff {
	const acceptedByKey = new Map<string, AddressSegment>();
	for (const seg of accepted) acceptedByKey.set(segKey(seg), seg);

	const currentByKey = new Map<string, AddressSegment>();
	for (const seg of current) currentByKey.set(segKey(seg), seg);

	const added: AddressSegment[] = [];
	const removed: AddressSegment[] = [];
	const moved: MovedSegment[] = [];

	for (const seg of current) {
		const prev = acceptedByKey.get(segKey(seg));
		if (!prev) {
			added.push(seg);
		} else if (prev.base !== seg.base || prev.range !== seg.range) {
			moved.push({
				space: seg.space,
				segment: seg.segment,
				oldBase: prev.base,
				oldRange: prev.range,
				newBase: seg.base,
				newRange: seg.range,
			});
		}
	}

	for (const seg of accepted) {
		if (!currentByKey.has(segKey(seg))) removed.push(seg);
	}

	added.sort(compareSegments);
	removed.sort(compareSegments);
	moved.sort((a, b) => a.space.localeCompare(b.space) || a.segment.localeCompare(b.segment));

	return {
		hasChanges: added.length > 0 || removed.length > 0 || moved.length > 0,
		added,
		removed,
		moved,
	};
}

/** Format address map additions, moves, and removals for human review. */
export function formatAddressMapDiff(diff: AddressMapDiff): string {
	if (!diff.hasChanges) return "BD address map matches accepted map.";
	const lines: string[] = ["BD address map changed compared to accepted map:"];
	if (diff.added.length > 0) {
		lines.push("Added:");
		for (const s of diff.added) lines.push(`- ${s.space} ${s.segment} @ ${s.base} (range ${s.range})`);
	}
	if (diff.moved.length > 0) {
		lines.push("Moved:");
		for (const m of diff.moved) lines.push(`- ${m.space} ${m.segment}: ${m.oldBase} -> ${m.newBase} (range ${m.oldRange} -> ${m.newRange})`);
	}
	if (diff.removed.length > 0) {
		lines.push("Removed:");
		for (const s of diff.removed) lines.push(`- ${s.space} ${s.segment} (was ${s.base}, range ${s.range})`);
	}
	return lines.join("\n");
}

async function readFirstExisting(paths: readonly string[]): Promise<{ path: string; text: string } | null> {
	for (const p of paths) {
		try {
			return { path: p, text: await readFile(p, "utf8") };
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		}
	}
	return null;
}

/** Compare the generated BD address map against the project's accepted map before building. */
export async function checkBdAddressMap(workspace: string): Promise<{ ok: boolean; text: string }> {
	const currentFile = await readFirstExisting([
		join(workspace, "reports/bd_address_map.json"),
		join(workspace, "bd_address_map.json"),
	]);
	if (!currentFile) {
		return { ok: false, text: "No BD address map found (expected reports/bd_address_map.json)." };
	}
	const current = parseAddressMap(currentFile.text);

	const acceptedFile = await readFirstExisting([
		join(workspace, "bd/accepted_address_map.json"),
		join(workspace, "accepted_address_map.json"),
		join(workspace, "reports/accepted_address_map.json"),
	]);
	if (!acceptedFile) {
		return {
			ok: true,
			text: `No accepted address map found; ${current.length} segment(s) recorded in ${currentFile.path}. Save as bd/accepted_address_map.json to enforce diffs.`,
		};
	}

	const accepted = parseAddressMap(acceptedFile.text);
	const diff = diffAddressMaps(accepted, current);
	return { ok: !diff.hasChanges, text: formatAddressMapDiff(diff) };
}
