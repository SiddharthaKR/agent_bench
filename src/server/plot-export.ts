import { lstat, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
export const MAX_PNG_BYTES = 10 * 1024 * 1024;

export function sanitizePlotName(rawName: string): { name: string; relPath: string } {
	let trimmed = rawName.trim();
	if (trimmed.toLowerCase().endsWith(".png")) trimmed = trimmed.slice(0, -4).trim();
	if (!trimmed) throw new Error("Plot name must not be empty.");
	if (trimmed.includes("..") || trimmed.includes("/") || trimmed.includes("\\")) {
		throw new Error("Invalid plot name: path separators and '..' are not allowed.");
	}
	const cleaned = trimmed.replace(/\s+/g, "-").replace(/[^a-zA-Z0-9._-]/g, "");
	if (!cleaned || cleaned === "." || cleaned === "..") {
		throw new Error("Invalid plot name: use letters, numbers, '.', '_' or '-'.");
	}
	return { name: cleaned, relPath: `plots/${cleaned}.png` };
}

export function decodePngData(dataUrlOrBase64: string, maxBytes = MAX_PNG_BYTES): Buffer {
	const raw = dataUrlOrBase64.trim();
	const prefix = "data:image/png;base64,";
	const b64 = raw.startsWith(prefix) ? raw.slice(prefix.length) : raw;
	if (!b64 || !/^[A-Za-z0-9+/=\r\n]+$/.test(b64)) {
		throw new Error("Invalid PNG data: expected base64-encoded PNG bytes.");
	}
	const bytes = Buffer.from(b64, "base64");
	if (bytes.length > maxBytes) {
		throw new Error(`PNG image is too large (${bytes.length} bytes; limit is ${maxBytes} bytes).`);
	}
	if (bytes.length < PNG_MAGIC.length || !bytes.subarray(0, PNG_MAGIC.length).equals(PNG_MAGIC)) {
		throw new Error("Invalid PNG data: missing PNG signature.");
	}
	return bytes;
}

export type SavePlotPngResult =
	| { ok: true; path: string }
	| { ok: false; exists: true; path: string; error: string };

export async function savePlotPng(options: {
	folder: string;
	name: string;
	data: string;
	overwrite?: boolean;
}): Promise<SavePlotPngResult> {
	const { relPath } = sanitizePlotName(options.name);
	const bytes = decodePngData(options.data);
	const root = path.resolve(options.folder);
	const abs = path.resolve(root, relPath);
	const rel = path.relative(root, abs);
	if (rel.startsWith("..") || path.isAbsolute(rel)) {
		throw new Error("Invalid plot path.");
	}
	if (!options.overwrite) {
		const existing = await lstat(abs).catch(() => null);
		if (existing) {
			return { ok: false, exists: true, path: relPath, error: `${relPath} already exists.` };
		}
	}
	await mkdir(path.dirname(abs), { recursive: true });
	await writeFile(abs, bytes);
	return { ok: true, path: relPath };
}
