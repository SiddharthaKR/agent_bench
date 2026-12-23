/**
 * TB-R4: keep the last compiling version of a generated bench. t03 (493466b-s1): the first bench compiled and ran 10
 * checks; later section edits broke it and five compiles in a row failed until the turn timed out.
 *
 * Before an edit to a bench with CHECKS markers is applied, the accepted text and the proposed text are compiled the
 * same way, in a temporary folder, with the other files of the bench's last compile or simulation. Only a syntax
 * regression is refused: the accepted text compiles and the proposed one does not. Without a baseline that compiles
 * (no earlier run, a missing tool, a timeout) nothing is judged, and a proposed text that times out or finds no
 * compiler is inconclusive, not a syntax error. The compiler runs in the temporary folder, so its outputs stay out of the
 * workspace; nothing in the workspace is written or restored. If the file on disk is no longer the accepted text when
 * the compiles finish, nothing is judged (the session's own byte check then refuses the stale edit).
 * A bench that compiles can still be wrong: this says nothing about its checks.
 *
 * Design files too (t05 cd49f011-s1: the first replace_lines removed a port's direction before any compile in the
 * session, and five more line edits never compiled again): a .v or .sv file is compiled on its own, when the agent
 * may compile at all (compile or run_sim in its tools). A file that needs other modules or includes does not compile
 * alone, so its baseline fails and nothing is judged; an interface change that only breaks other files passes.
 */
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { ToolContext } from "../types.ts";
import { expandCommand } from "./compile.ts";

const TIMEOUT_MS = 30_000;
const norm = (rel: string) => path.posix.normalize(rel.replace(/\\/g, "/")).replace(/^\.\//, "");

export async function sectionCompileRegression(
	ctx: Pick<ToolContext, "workspace" | "commands" | "exec" | "signal">,
	planned: { path: string; before: string; after: string; isNew: boolean },
	lastInputs: readonly string[] | undefined,
	ja: boolean,
	mayCompile = false,
): Promise<string | undefined> {
	if (planned.isNew || planned.before === planned.after) return undefined;
	const template = ctx.commands?.compile ?? [];
	const rel = norm(planned.path);
	const generated = planned.before.includes("CHECKS BEGIN");
	const known = lastInputs?.some((input) => norm(input) === rel) ? lastInputs : undefined;
	// A generated bench needs its design to compile; a design file is tried on its own.
	const inputs = known ?? (!generated && mayCompile && /\.s?v$/i.test(rel) ? [rel] : undefined);
	if (!template.length || !inputs) return undefined;
	lastInputs = inputs;
	const dir = await mkdtemp(path.join(os.tmpdir(), "tb-r4-"));
	try {
		const compile = async (label: string, text: string) => {
			const copy = path.join(dir, label, path.basename(rel));
			await mkdir(path.dirname(copy), { recursive: true });
			await writeFile(copy, text);
			const files = lastInputs.map((input) => norm(input) === rel ? copy : path.resolve(ctx.workspace, input));
			const { program, args } = expandCommand(template, files, path.join(dir, label, "out"));
			// A compiler that cannot be run is inconclusive: the guard never fails the edit it is checking (chain-11 gate).
			const r = await ctx.exec(program, args, { cwd: path.join(dir, label), timeoutMs: TIMEOUT_MS, ...(ctx.signal ? { signal: ctx.signal } : {}) }).catch(() => undefined);
			if (!r) return { result: "inconclusive" as const, text: "" };
			const result = r.timedOut || r.notFound ? "inconclusive" as const : r.code === 0 ? "compiles" as const : "fails" as const;
			return { result, text: `${r.stdout}\n${r.stderr}`.split(copy).join(planned.path) };
		};
		if ((await compile("accepted", planned.before)).result !== "compiles") return undefined;
		const proposed = await compile("proposed", planned.after);
		if (proposed.result !== "fails") return undefined;
		const now = await readFile(path.resolve(ctx.workspace, rel), "utf8").catch(() => undefined);
		if (now?.replace(/\r\n?/g, "\n") !== planned.before) return undefined;
		const errors = proposed.text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).slice(0, 5);
		if (!generated) return ja
			? [`${planned.path} は書き込みませんでした。現在のファイルはコンパイルできますが、この変更後はコンパイルできません:`, ...errors, "ファイルは変更されていません。read_file で該当行を読み直し、コンパイルできる形で変更してください。大きな変更の一部 (ポート名の変更など) なら、その範囲全体を 1 回の編集でまとめて変更してください。"].join("\n")
			: [`Nothing was written to ${planned.path}: the file as it is compiles, and with this change it does not:`, ...errors, "The file is unchanged. Read the lines again with read_file and make a change that still compiles. If this is one step of a larger change (such as renaming a port), make the whole change in one edit over the full range."].join("\n");
		return ja
			? [`${planned.path} は書き込みませんでした。現在のテストベンチはコンパイルできますが、この変更後はコンパイルできません:`, ...errors, "ファイルは変更されていません。CHECKS の間だけを、コンパイルできる形で書き直してください。"].join("\n")
			: [`Nothing was written to ${planned.path}: the bench as it is compiles, and with this change it does not:`, ...errors, "The file is unchanged. Rewrite only the CHECKS section so that it still compiles."].join("\n");
	} finally {
		await rm(dir, { recursive: true, force: true }).catch(() => undefined);
	}
}
