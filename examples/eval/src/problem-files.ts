/**
 * The files one VerilogEval problem left behind, for the Evals screen: the spec, what each
 * judge scored (the RTL it copied and its compile and simulation logs), each raw step's full
 * reply, and, before any judge has run, the design files the run is still writing.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

export interface ProblemFile {
	label: string;
	/** Path inside the problem folder, with forward slashes. */
	path: string;
	text: string;
	truncated?: boolean;
}

const MAX_BYTES = 256 * 1024;
const DESIGN = /\.(sv|svh|v|vh)$/i;

function readCapped(file: string): { text: string; truncated?: boolean } {
	const size = statSync(file).size;
	const buffer = readFileSync(file);
	return size > MAX_BYTES ? { text: buffer.subarray(0, MAX_BYTES).toString("utf8"), truncated: true } : { text: buffer.toString("utf8") };
}

function isFile(file: string): boolean {
	return existsSync(file) && statSync(file).isFile();
}

function designFiles(dir: string, base: string): string[] {
	if (!existsSync(dir)) return [];
	return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) return designFiles(full, base);
		return entry.isFile() && DESIGN.test(entry.name) ? [full] : [];
	}).sort();
}

/** Reads the files of the problem folder `base` (the parent of its work/ folder). */
export function readProblemFiles(base: string, judges: readonly { id: string; name: string }[]): ProblemFile[] {
	const files: ProblemFile[] = [];
	const add = (label: string, file: string) => {
		if (!isFile(file)) return;
		const content = readCapped(file);
		files.push({ label, path: path.relative(base, file).replace(/\\/g, "/"), ...content });
	};
	add("Spec", path.join(base, "work", "spec.md"));
	let judged = false;
	for (const judge of judges) {
		const dir = path.join(base, `judge-${judge.id}`);
		if (!existsSync(dir)) continue;
		judged = true;
		const rtl = path.join(dir, "TopModule.sv");
		if (isFile(rtl)) add(`${judge.name}: RTL`, rtl);
		else add(`${judge.name}: judge log`, path.join(dir, "judge.log"));
		for (const [name, label] of [["compile.log", "compile log"], ["simulate.log", "simulation log"]] as const) {
			const log = path.join(dir, name);
			if (isFile(log) && statSync(log).size > 0) add(`${judge.name}: ${label}`, log);
		}
	}
	const raws = existsSync(base) ? readdirSync(base).filter((name) => name.startsWith("raw-")).sort() : [];
	for (const name of raws) add(raws.length > 1 ? `Raw reply (${name.slice(4)})` : "Raw reply", path.join(base, name, "reply.txt"));
	if (!judged) for (const file of designFiles(path.join(base, "work", "rtl"), base)) add(path.relative(path.join(base, "work"), file).replace(/\\/g, "/"), file);
	return files;
}
