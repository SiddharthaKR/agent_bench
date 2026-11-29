import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import path from "node:path";
import { filePath } from "./files.ts";
import { HttpError } from "./responses.ts";

const PCAP_EXTENSIONS = new Set([".pcap", ".pcapng", ".cap"]);

export async function findWireshark(
	configured?: string,
	searchPath = process.env.PATH ?? "",
	fallback = process.platform === "win32" ? "C:/Program Files/Wireshark/Wireshark.exe" : "",
): Promise<string | undefined> {
	const name = process.platform === "win32" ? "wireshark.exe" : "wireshark";
	const dirs = searchPath.split(path.delimiter).map(dir => dir.replace(/^"(.*)"$/, "$1")).filter(Boolean);
	for (const candidate of [configured, ...dirs.map(dir => path.join(dir, name)), fallback]) {
		if (!candidate || (process.platform === "win32" && !/\.exe$/i.test(candidate))) continue;
		try {
			await access(candidate, constants.X_OK);
			if ((await stat(candidate)).isFile()) return path.resolve(candidate);
		} catch { /* Try the next location. */ }
	}
	return undefined;
}

/**
 * Resolves a capture path (either a relative workspace path or a remote path whose
 * basename was copied into `.agentbench/fetched/`) to an existing pcap inside `folder`.
 */
export async function resolveLocalPcap(folder: string, file: unknown): Promise<{ abs: string; rel: string } | undefined> {
	if (typeof file !== "string" || !file.trim()) return undefined;
	const raw = file.trim();
	const candidates: string[] = [];
	if (!path.isAbsolute(raw) && !raw.startsWith("/")) {
		candidates.push(raw);
	}
	const base = path.posix.basename(raw.replace(/\\/g, "/"));
	if (base && base !== "." && base !== "..") {
		candidates.push(path.posix.join(".agentbench", "fetched", base));
	}
	for (const candidate of candidates) {
		let target: { abs: string; rel: string };
		try {
			target = filePath(folder, candidate);
		} catch {
			continue;
		}
		if (!PCAP_EXTENSIONS.has(path.extname(target.abs).toLowerCase())) continue;
		if ((await stat(target.abs).catch(() => null))?.isFile()) return target;
	}
	return undefined;
}

export async function openWireshark(executable: string, folder: string, file: unknown): Promise<void> {
	const target = await resolveLocalPcap(folder, file);
	if (!target) {
		throw new HttpError(400, "Select an existing fetched pcap file inside the open folder.");
	}
	await new Promise<void>((resolve, reject) => {
		const child = spawn(executable, [target.abs], { detached: true, stdio: "ignore" });
		child.once("error", reject);
		child.once("spawn", () => { child.unref(); resolve(); });
	});
}
