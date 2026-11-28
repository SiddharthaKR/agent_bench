import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import path from "node:path";
import { filePath } from "./files.ts";
import { HttpError } from "./responses.ts";

export async function findGtkWave(configured?: string, searchPath = process.env.PATH ?? "",
	fallback = process.platform === "win32" ? "C:/iverilog/gtkwave/bin/gtkwave.exe" : ""): Promise<string | undefined> {
	const name = process.platform === "win32" ? "gtkwave.exe" : "gtkwave";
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

export async function openGtkWave(executable: string, folder: string, file: unknown): Promise<void> {
	const target = filePath(folder, file);
	if (path.extname(target.abs).toLowerCase() !== ".vcd" || !(await stat(target.abs).catch(() => null))?.isFile()) {
		throw new HttpError(400, "Select an existing VCD file.");
	}
	await new Promise<void>((resolve, reject) => {
		const child = spawn(executable, [target.abs], { detached: true, stdio: "ignore" });
		child.once("error", reject);
		child.once("spawn", () => { child.unref(); resolve(); });
	});
}
