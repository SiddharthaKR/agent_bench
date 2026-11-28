import { existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import path from "node:path";

const roots = new Map<string, string>();
export const catalogDir = (root: string) => path.join(root, "data", "ip", "xilinx");

function layout(candidate?: string) {
	if (!candidate) return;
	for (const root of [path.resolve(candidate), path.resolve(candidate, "Vivado")]) {
		if (statSync(catalogDir(root), { throwIfNoEntry: false })?.isDirectory()) return root;
	}
}

function fromPath() {
	const executables = process.platform === "win32" ? ["vivado.bat", "vivado.exe", "vivado.cmd"] : ["vivado"];
	for (const dir of (process.env.PATH || "").split(path.delimiter).filter(Boolean)) {
		for (const exe of executables) {
			const file = path.join(dir.replace(/^"|"$/g, ""), exe);
			if (!existsSync(file)) continue;
			const root = layout(path.dirname(path.dirname(realpathSync(file))));
			if (root) return root;
		}
	}
}

function newest() {
	const candidates: { version: string; root: string }[] = [];
	for (const base of ["C:/AMDDesignTools", "C:/Xilinx", "/tools/Xilinx", "/opt/Xilinx"]) {
		if (!existsSync(base)) continue;
		for (const version of readdirSync(base).filter(v => /^\d+(\.\d+)*$/.test(v))) {
			const root = layout(path.join(base, version));
			if (root) candidates.push({ version, root });
		}
	}
	return candidates.sort((a, b) => b.version.localeCompare(a.version, "en", { numeric: true }))[0]?.root;
}

export function findVivadoRoot(configured?: string): string | undefined {
	const key = JSON.stringify([configured, process.env.XILINX_VIVADO, process.env.PATH]);
	const cached = roots.get(key);
	if (cached) return cached;
	const root = configured ? layout(configured) : layout(process.env.XILINX_VIVADO) ?? fromPath() ?? newest();
	if (root) roots.set(key, root);
	return root;
}
