import { editIntegrity } from "./edit_integrity.ts";
import { pythonEditHints } from "./python_hints.ts";
import { tclReportHints } from "./tcl_hints.ts";

/**
 * Daily H3.2: what an edit tool adds to its result about the file it just wrote. Advice only; the edit is kept.
 * - Verilog/SystemVerilog: interface losses from edit_integrity (module renamed, port or parameter removed, port
 *   direction or width changed). Additions are not named, since a requested new port is a legitimate change (b711-s2 t04).
 * - Python: calls to a @property of the same file (c6d8-s1 t08).
 * - Tcl: report parsing that cannot match a Vivado timing summary (t09); with RV6's tcl_check turned on, how to check it.
 */
export function editHints(rel: string, before: string | undefined, after: string, ja = false, tclCheck = false): string[] {
	if (/\.py$/i.test(rel)) return pythonEditHints(rel, after);
	if (/\.tcl$/i.test(rel)) return [...tclReportHints(after, ja), ...(tclCheck ? [ja
		? `${rel} のプレーンな Tcl の部分は tcl_check path: ${rel} で確認できます（Tcl のセーフモードでサンプルのタイミングレポートに対して実行します）。`
		: `Check the plain-Tcl part of ${rel} with tcl_check path: ${rel} (it runs in Tcl safe mode against a sample timing report).`] : [])];
	if (!/\.s?v$/i.test(rel) || before === undefined) return [];
	const lost = editIntegrity({ path: rel, before, after }).findings
		.flatMap((line) => /^Interface changed: (.+)$/.exec(line)?.[1] ?? [])
		.filter((change) => !/ added$/.test(change));
	if (!lost.length) return [];
	const module = /^\s*module\s+([A-Za-z_]\w*)/m.exec(before)?.[1];
	const removed = lost.filter((change) => / removed$/.test(change)).map((change) => change.replace(/ removed$/, ""));
	const changed = lost.filter((change) => !/ removed$/.test(change));
	const parts = [removed.length ? `removed ${removed.join(", ")}` : "", changed.length ? `changed ${changed.join(", ")}` : ""].filter(Boolean);
	return [`Interface: this edit ${parts.join(" and ")}${module ? ` of module ${module}` : ""}. Keep them unless the request asks to change them.`];
}
