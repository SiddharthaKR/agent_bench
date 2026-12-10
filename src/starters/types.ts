export type StarterId =
	| "vivado-new"
	| "vivado-existing"
	| "vivado-bd-ref"
	| "vitis-hls-new"
	| "vitis-app"
	| "git-hdl-repo"
	| "factory-project"
	| "factory-kcu116-press"
	| "factory-kcu116-led"
	| "factory-scu35-capture"
	| "factory-stream-counter";

export interface StarterFieldOption {
	value: string;
	label: string;
}

export interface BoardPreset {
	part: string;
	label: string;
}

export const BOARD_PRESETS: readonly BoardPreset[] = [
	{ part: "xczu48dr-fsvg1517-2-e", label: "Private target RFSoC (the private RFSoC device)" },
	{ part: "xczu9eg-ffvb1156-2-e", label: "ZCU102 (xczu9eg-ffvb1156-2-e)" },
	{ part: "xc7z020clg400-1", label: "Zybo Z7-20 / Red Pitaya-20 (xc7z020clg400-1)" },
	{ part: "xc7a100tcsg324-1", label: "Arty A7-100T (xc7a100tcsg324-1)" },
];

export const PART_PRESETS: StarterFieldOption[] = [
	...BOARD_PRESETS.map((b) => ({ value: b.part, label: b.label })),
	{ value: "custom", label: "Custom part" },
];

export interface StarterField {
	name: string;
	label: string;
	kind: "text" | "select";
	defaultValue: string;
	placeholder?: string;
	options?: StarterFieldOption[];
	required?: boolean;
}

export interface StarterInfo {
	id: StarterId;
	label: string;
	summary: string;
	fields: StarterField[];
}

export interface DetectedDetails {
	xprFile?: string;
	tclFile?: string;
	bdTclFile?: string;
	buildScript?: string;
	timingScript?: string;
	handoffScript?: string;
	makefile?: string;
	boardPart?: string;
	part?: string;
	top?: string;
	bds?: string[];
	ips?: string[];
	freeAddressRange?: string;
	hlsFiles?: string[];
	hdlDirs?: string[];
	tbDirs?: string[];
	hdlModules?: string[];
	testbenches?: string[];
	hasGit?: boolean;
}

export interface DetectResult {
	suggested: StarterId | null;
	reason: string;
	detected: DetectedDetails;
}

export interface StarterFileEntry {
	path: string;
	status: "create" | "exists" | "written" | "skipped";
}

export interface ApplyStarterResult {
	starter: StarterId;
	dryRun: boolean;
	files: StarterFileEntry[];
}

export interface PlannedFile {
	path: string;
	content: string;
}

const IDENT_RE = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/;
const PART_RE = /^[A-Za-z0-9_.:-]{2,64}$/;

export function assertSafeIdentifier(value: string, label: string): string {
	const trimmed = value.trim();
	if (!IDENT_RE.test(trimmed)) {
		throw new Error(`${label} must start with a letter or underscore and use only letters, digits, _ or -.`);
	}
	return trimmed;
}

export function assertSafePart(value: string): string {
	const trimmed = value.trim();
	if (!PART_RE.test(trimmed)) {
		throw new Error("Part name contains unsupported characters.");
	}
	return trimmed;
}

export function assertSafeRelativePath(value: string, label: string): string {
	const trimmed = value.trim().replace(/\\/g, "/");
	if (!trimmed || trimmed.startsWith("/") || /^[A-Za-z]:/.test(trimmed) || trimmed.split("/").includes("..")) {
		throw new Error(`${label} must be a relative path inside the project folder.`);
	}
	return trimmed;
}
