import { lstat, readdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { DetectedDetails, DetectResult } from "./types.ts";

const HDL_DIR_CANDIDATES = ["rtl", "hdl", "src", "verilog", "sv", "vhdl"];
const TB_DIR_CANDIDATES = ["tb", "sim", "testbench", "bench"];
const HDL_EXT_RE = /\.(v|sv|vhd|vhdl)$/i;

function parseXprXml(xml: string): { part?: string; top?: string; bds: string[]; ips: string[] } {
	const part = /<Option\s+Name="Part"\s+Val="([^"]+)"/i.exec(xml)?.[1];
	const top = /<Option\s+Name="TopModule"\s+Val="([^"]+)"/i.exec(xml)?.[1];
	const bds = [...new Set([...xml.matchAll(/\/([^/"\\]+)\.bd"/gi)].map((m) => m[1]!))];
	const ips = [...new Set([...xml.matchAll(/\/([^/"\\]+)\.xci"/gi)].map((m) => m[1]!))];
	return { part, top, bds, ips };
}

function parseProjectTcl(tcl: string): { part?: string; boardPart?: string; top?: string; bds: string[]; ips: string[] } {
	const part = /(?:-part|set_property\s+part)\s+\{?([A-Za-z0-9_-]+)\}?/i.exec(tcl)?.[1];
	const boardPart = /set_property\s+BOARD_PART\s+\{?([A-Za-z0-9_.:-]+)\}?/i.exec(tcl)?.[1];
	const top = /set_property\s+top\s+\{?([A-Za-z0-9_]+)\}?/i.exec(tcl)?.[1];
	const bds = [...new Set([...tcl.matchAll(/create_bd_design\s+["']?([A-Za-z0-9_]+)["']?/gi)].map((m) => m[1]!))];
	const ips = [
		...new Set([
			...[...tcl.matchAll(/xilinx\.com:ip:([A-Za-z0-9_]+):/gi)].map((m) => m[1]!),
			...[...tcl.matchAll(/create_bd_cell\s+[^\n]*?-vlnv\s+[^\s:]+:[^\s:]+:([A-Za-z0-9_]+):/gi)].map((m) => m[1]!),
		]),
	];
	return { part, boardPart, top, bds, ips };
}

/** Find an unused 64 KiB AXI-Lite slot in the peripheral window inferred from assign_bd_address. */
export function findFreeAddressRange(tcl: string): string {
	const used: Array<{ start: bigint; end: bigint }> = [];
	for (const match of tcl.matchAll(/assign_bd_address[^\n]*?-offset\s+(0x[0-9a-fA-F]+)\s+-range\s+(0x[0-9a-fA-F]+)/g)) {
		const start = BigInt(match[1]!);
		const range = BigInt(match[2]!);
		used.push({ start, end: start + range });
	}
	const step = 0x10000n;
	const peripheralEntries = used.filter((u) => (u.end - u.start) <= 0x1000000n && u.start >= 0x40000000n);
	const windowBase = peripheralEntries.length > 0 ? (peripheralEntries[0]!.start & 0xf0000000n) : 0x80000000n;
	let candidate = windowBase;
	const limit = windowBase + 0x01000000n;
	while (candidate < limit) {
		const candEnd = candidate + step;
		const overlaps = used.some((u) => candidate < u.end && candEnd > u.start);
		if (!overlaps) {
			return `0x${candidate.toString(16).padStart(8, "0")} (64K)`;
		}
		candidate += step;
	}
	return `0x${limit.toString(16).padStart(8, "0")} (64K)`;
}

async function readIfExists(filePath: string, maxBytes = 512 * 1024): Promise<string | null> {
	try {
		const raw = await readFile(filePath, "utf8");
		return raw.length > maxBytes ? raw.slice(0, maxBytes) : raw;
	} catch {
		return null;
	}
}

async function hasGitRepo(folder: string): Promise<boolean> {
	let current = path.resolve(folder);
	for (let depth = 0; depth < 4; depth++) {
		try {
			await lstat(path.join(current, ".git"));
			return true;
		} catch {
			const parent = path.dirname(current);
			if (parent === current) break;
			current = parent;
		}
	}
	return false;
}

function pickPreferredTcl(tcls: string[]): string[] {
	return [...tcls].sort((a, b) => {
		const score = (name: string) => {
			const lower = name.toLowerCase();
			if (lower === "base.tcl") return 0;
			if (lower.includes("bd")) return 1;
			return 2;
		};
		return score(a) - score(b) || a.localeCompare(b);
	});
}

export async function detectStarter(folder: string): Promise<DetectResult> {
	let entries: Array<{ name: string; isFile: () => boolean; isDirectory: () => boolean }> = [];
	try {
		entries = await readdir(folder, { withFileTypes: true });
	} catch {
		return { suggested: null, reason: "Folder could not be read.", detected: {} };
	}

	const files = entries.filter((e) => e.isFile()).map((e) => e.name);
	const dirs = new Set(entries.filter((e) => e.isDirectory()).map((e) => e.name));
	const detected: DetectedDetails = {};

	// 1. Vivado block design kept in Tcl (e.g. base.tcl / bd.tcl + build/timing scripts).
	const tclFiles = pickPreferredTcl(files.filter((f) => f.toLowerCase().endsWith(".tcl")));
	for (const tclFile of tclFiles) {
		const tclText = await readIfExists(path.join(folder, tclFile), 1024 * 1024);
		if (tclText && /\b(create_bd_design|create_bd_cell|assign_bd_address)\b/.test(tclText)) {
			const parsed = parseProjectTcl(tclText);
			detected.bdTclFile = tclFile;
			detected.tclFile = tclFile;
			detected.part = parsed.part;
			detected.boardPart = parsed.boardPart;
			detected.top = parsed.top ?? (parsed.bds[0] ? `${parsed.bds[0]}_wrapper` : undefined);
			detected.bds = parsed.bds;
			detected.ips = parsed.ips;
			detected.freeAddressRange = findFreeAddressRange(tclText);
			detected.buildScript = tclFiles.find((f) => f !== tclFile && /(build|bitstream|impl|synth).*\.tcl$/i.test(f));
			detected.timingScript = tclFiles.find((f) => f !== tclFile && /timing.*\.tcl$/i.test(f));
			detected.handoffScript = tclFiles.find((f) => f !== tclFile && /(handoff|xsa|export).*\.tcl$/i.test(f));
			detected.makefile = files.find((f) => f === "makefile" || f === "Makefile");
			return {
				suggested: "vivado-bd-ref",
				reason: `Found block-design Tcl ${tclFile}.`,
				detected,
			};
		}
	}

	// 2. Existing Git HDL repo (HDL folders + testbenches + build scripts).
	const gitPresent = await hasGitRepo(folder);
	const hlsProbeFiles: string[] = [];
	const hdlDirs: string[] = [];
	const hdlModules: string[] = [];
	for (const dirName of HDL_DIR_CANDIDATES) {
		if (!dirs.has(dirName)) continue;
		const subEntries = await readdir(path.join(folder, dirName)).catch(() => [] as string[]);
		const hdlFiles = subEntries.filter((f) => HDL_EXT_RE.test(f)).sort();
		if (hdlFiles.length > 0) {
			hdlDirs.push(dirName);
			for (const f of hdlFiles) {
				hdlModules.push(f.replace(HDL_EXT_RE, ""));
			}
		}
	}
	const rootHdlFiles = gitPresent ? files.filter((f) => HDL_EXT_RE.test(f)).sort() : [];
	if (hdlDirs.length > 0 || rootHdlFiles.length > 0) {
		if (hdlDirs.length === 0) {
			hdlDirs.push(".");
			for (const f of rootHdlFiles) hdlModules.push(f.replace(HDL_EXT_RE, ""));
		}
		const tbDirs: string[] = [];
		const testbenches: string[] = [];
		for (const tbDir of TB_DIR_CANDIDATES) {
			if (!dirs.has(tbDir)) continue;
			const tbEntries = await readdir(path.join(folder, tbDir)).catch(() => [] as string[]);
			const tbs = tbEntries.filter((f) => HDL_EXT_RE.test(f)).sort();
			if (tbs.length > 0) {
				tbDirs.push(tbDir);
				for (const f of tbs) testbenches.push(`${tbDir}/${f}`);
			}
		}
		const buildCandidates = ["Makefile", "makefile", "make.bat", "build.sh", ...tclFiles];
		const buildScript = buildCandidates.find((c) => files.includes(c));
		detected.hdlDirs = hdlDirs;
		detected.tbDirs = tbDirs;
		detected.hdlModules = [...new Set(hdlModules)];
		detected.testbenches = testbenches;
		detected.buildScript = buildScript;
		detected.hasGit = gitPresent;
		return {
			suggested: "git-hdl-repo",
			reason: `Found HDL sources in ${hdlDirs.join(", ")} (${detected.hdlModules.length} module${detected.hdlModules.length === 1 ? "" : "s"}).`,
			detected,
		};
	}

	// 3. Existing Vivado project (.xpr or project Tcl).
	const xpr = files.find((f) => f.endsWith(".xpr"));
	if (xpr) {
		const xml = await readIfExists(path.join(folder, xpr));
		const parsed = xml ? parseXprXml(xml) : { bds: [], ips: [] };
		detected.xprFile = xpr;
		detected.part = parsed.part;
		detected.top = parsed.top;
		detected.bds = parsed.bds;
		detected.ips = parsed.ips;
		return {
			suggested: "vivado-existing",
			reason: `Found Vivado project ${xpr}.`,
			detected,
		};
	}

	for (const tcl of tclFiles) {
		const tclText = await readIfExists(path.join(folder, tcl));
		if (tclText && /\b(create_project|open_project)\b/.test(tclText)) {
			const parsed = parseProjectTcl(tclText);
			detected.tclFile = tcl;
			detected.part = parsed.part;
			detected.top = parsed.top;
			detected.bds = parsed.bds;
			detected.ips = parsed.ips;
			return {
				suggested: "vivado-existing",
				reason: `Found Vivado Tcl script ${tcl}.`,
				detected,
			};
		}
	}

	// 4. Vitis HLS C++ sources with #pragma HLS.
	const cppDirs = [".", "src"];
	for (const relDir of cppDirs) {
		const fullDir = relDir === "." ? folder : path.join(folder, relDir);
		const dirFiles = await readdir(fullDir).catch(() => [] as string[]);
		for (const f of dirFiles) {
			if (!/\.(c|cpp|cc|cxx|h|hpp)$/i.test(f)) continue;
			const text = await readIfExists(path.join(fullDir, f), 128 * 1024);
			if (text && /#\s*pragma\s+HLS\b/i.test(text)) {
				hlsProbeFiles.push(relDir === "." ? f : `${relDir}/${f}`);
			}
		}
	}
	if (hlsProbeFiles.length > 0) {
		detected.hlsFiles = hlsProbeFiles;
		return {
			suggested: "vitis-hls-new",
			reason: `Found #pragma HLS in ${hlsProbeFiles[0]}.`,
			detected,
		};
	}

	return {
		suggested: null,
		reason: "No existing Vivado, BD Tcl, HDL repo, or HLS project detected.",
		detected,
	};
}
