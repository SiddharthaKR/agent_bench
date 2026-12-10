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

export interface StartersResponse {
	suggested: StarterId | null;
	reason: string;
	detected: DetectedDetails;
	starters: StarterInfo[];
}

export interface StarterFileEntry {
	path: string;
	status: "create" | "exists" | "written" | "skipped";
}

export interface ApplyStarterResponse {
	starter: StarterId;
	dryRun: boolean;
	files: StarterFileEntry[];
}

export function pickInitialStarter(starters: readonly StarterInfo[], suggested: string | null): StarterId {
	if (suggested && starters.some((s) => s.id === suggested)) return suggested as StarterId;
	return starters[0]?.id ?? "vivado-new";
}

export function defaultAnswersForStarter(starter: StarterInfo, detected?: DetectedDetails): Record<string, string> {
	const out: Record<string, string> = {};
	for (const field of starter.fields) {
		out[field.name] = field.defaultValue;
	}
	if (detected?.top && Object.hasOwn(out, "top")) out.top = detected.top;
	if (detected?.part && Object.hasOwn(out, "part")) out.part = detected.part;
	if (detected?.hdlModules?.length && Object.hasOwn(out, "module")) {
		out.module = detected.hdlModules[0]!;
	}
	return out;
}

export function summarizeDryRun(files: readonly StarterFileEntry[]): { toCreate: number; existing: number } {
	let toCreate = 0;
	let existing = 0;
	for (const f of files) {
		if (f.status === "create" || f.status === "written") toCreate++;
		else existing++;
	}
	return { toCreate, existing };
}

async function callJson<T>(url: string, init?: RequestInit): Promise<T> {
	const response = await fetch(url, init);
	const data = (await response.json().catch(() => ({}))) as { error?: string };
	if (!response.ok) throw new Error(data.error ?? `The server answered ${response.status}.`);
	return data as T;
}

export function fetchStarters(folder: string): Promise<StartersResponse> {
	return callJson<StartersResponse>(`/api/starters?${new URLSearchParams({ folder }).toString()}`);
}

export function applyStarterApi(
	folder: string,
	starter: StarterId,
	answers: Record<string, string>,
	dryRun: boolean,
): Promise<ApplyStarterResponse> {
	return callJson<ApplyStarterResponse>("/api/starters/apply", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ folder, starter, answers, dryRun }),
	});
}
