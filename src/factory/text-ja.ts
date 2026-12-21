/**
 * Japanese text for the Factory plan card and final answer (UI check 2026-12-21: both were English in the Japanese
 * edition). Only the harness's own sentences are translated, line by line; paths, module and step names, check ids,
 * diffs and tool output stay verbatim, and a sentence with no entry here stays English rather than being guessed.
 * English output is never passed through this, and the model still reads the English tool result.
 */

const STAGE_JA: Record<string, string> = {
	synthesis: "合成", implementation: "インプリメンテーション", "bitstream generation": "ビットストリーム生成", simulation: "シミュレーション",
	"synthesis and implementation": "合成とインプリメンテーション", "synthesis, implementation and the bitstream": "合成、インプリメンテーション、ビットストリーム生成",
};
const stages = (list: string) => list.split(", ").map((s) => STAGE_JA[s] ?? s).join("、");
const STATUS_JA: Record<string, string> = { added: "追加", modified: "変更", deleted: "削除" };

/** Whole-line labels, matched at the start of a line. */
const LINES: [RegExp, (...m: string[]) => string][] = [
	[/^Prepared factory task:$/, () => "準備したファクトリータスク:"],
	[/^Project: (.+)$/, (p) => `プロジェクト: ${p}`],
	[/^Vivado project: (.+?) \(part (.+)\)$/, (x, p) => `Vivado プロジェクト: ${x}（パーツ ${p}）`],
	[/^Vivado project: (.+)$/, (x) => `Vivado プロジェクト: ${x}`],
	[/^Scope: the child definition chosen by the user, (.+?)\. (.+)$/, (h, rest) => `範囲: ユーザーが選んだ子定義 ${h}。${rest}`],
	[/^Target: (.+?) in (\S+?); instances (.+)$/, (m, f, i) => `対象: ${f} の ${m}。インスタンス: ${i}`],
	[/^Target: (.+?) in (\S+)$/, (m, f) => `対象: ${f} の ${m}`],
	[/^May change: nothing \(verification only\)$/, () => "変更してよいファイル: なし（検証のみ）"],
	[/^May change: (.+)$/, (l) => `変更してよいファイル: ${l}`],
	[/^Checks: (.+)$/, (l) => `チェック: ${l}`],
	[/^Limit: (.+)$/, (l) => `制限: ${l}`],
	[/^Context: (.+)$/, (l) => `参考情報: ${l}`],
	[/^Stops after: (.+) \((\w+)\)\.$/, (n, a) => `停止位置: ${n}（${a}）の後。`],
	[/^Not run: (.+)\.$/, (l) => `実行しないステップ: ${l}。`],
	[/^Stopped after (.+) \((\w+)\) as requested\. Not run yet: (.+)\.$/, (n, a, l) => `依頼どおり ${n}（${a}）の後で停止しました。まだ実行していないステップ: ${l}。`],
	[/^Paused before (.+)\. Ask to continue to resume it\.$/, (n) => `${n} の前で一時停止しています。再開するには続行を依頼してください。`],
	[/^First failure \((.+)\):$/, (n) => `最初の失敗（${n}）:`],
	[/^Not complete: the request also needs software changes \((.+)\), which this route does not make\.$/, (s) => `未完了: 依頼にはソフトウェアの変更（${s}）も必要ですが、このルートでは行いません。`],
	[/^Apply refused: (.+)$/, (m) => `適用が拒否されました: ${m}`],
	[/^Verified candidate: (.+) passed on the final revision\.$/, (l) => `検証済みの候補: 最終リビジョンで ${l} が合格しました。`],
	[/^Candidate: (.+)$/, (p) => `候補: ${p}`],
	[/^Published snapshot: (.+)$/, (p) => `公開したスナップショット: ${p}`],
	[/^Changed files: none$/, () => "変更されたファイル: なし"],
	[/^Changed files:$/, () => "変更されたファイル:"],
	[/^- (added|modified|deleted) (\S.* \(\+\d+ -\d+\))$/, (s, rest) => `- ${STATUS_JA[s]} ${rest}`],
	[/^Applied to the open project: (.+)\. The originals are kept in (.+)\.$/, (f, b) => `開いているプロジェクトに適用しました: ${f}。元のファイルは ${b} に保存しています。`],
];

/** Harness sentences inside a line (a limit, a check description), replaced wherever they occur. */
const SENTENCES: [RegExp, (...m: string[]) => string][] = [
	[/The project's own benche?s? (.+?) on an isolated copy\./g, (b) => `プロジェクト自身のベンチ ${b} を分離したコピーで実行します。`],
	[/The project's own benche?s? (.+?) on the unmodified copy and after each change\./g, (b) => `プロジェクト自身のベンチ ${b} を、変更前のコピーと各変更の後に実行します。`],
	[/Vivado (synthesis, implementation and the bitstream|synthesis and implementation|synthesis) with the project's own active runs on the candidate copy of (.+?)\./g, (s, x) => `候補コピーの ${x} で、プロジェクト自身のアクティブな run を使い Vivado の${stages(s)}を実行します。`],
	[/Setup and hold slack from the routed design's timing summary of this build\./g, () => "このビルドの配線後タイミングサマリーからセットアップとホールドのスラックを確認します。"],
	[/An independent bench at (\S+), written by a separate test worker for the requested change\./g, (p) => `要求された変更に対して別のテストワーカーが書く、${p} の独立したベンチ。`],
	[/(\S+(?:, \S+)*) must be instantiated under (\S+?)\./g, (m, t) => `${m} が ${t} の下にインスタンス化されていること。`],
	[/Vivado adds (.+?) to the active design source set (\S+) of (\S+?) on the candidate copy, reopens it and checks membership, compile order and (.+?) under (\S+?)\. The \.xpr change is part of the reviewed diff\./g,
		(f, s, x, m, t) => `Vivado が候補コピー上で ${f} を ${x} のアクティブなデザインソースセット ${s} に追加し、開き直して、所属、コンパイル順、${t} の下の ${m} を確認します。.xpr の変更はレビュー対象の差分に含まれます。`],
	[/Native Vivado RTL lint \(synth_design -lint\) of (\S+) and the modules beneath it, from the active design source set (\S+) of (\S+?), on an isolated copy\./g,
		(m, s, x) => `${x} のアクティブなデザインソースセット ${s} から、${m} とその下位モジュールに Vivado ネイティブの RTL リント（synth_design -lint）を分離したコピーで実行します。`],
	[/Lint of (.+?) \((\S+) and the modules beneath it\) on an isolated copy, with the configured Verilator lint and the built-in text checks\./g,
		(f, m) => `${f}（${m} とその下位モジュール）を、設定された Verilator リントと組み込みテキストチェックで、分離したコピー上でリントします。`],
	[/Built-in text checks of (.+?) \((\S+) and the modules beneath it\)\. No lint engine runs: limited coverage\./g,
		(f, m) => `${f}（${m} とその下位モジュール）の組み込みテキストチェック。リントエンジンは実行しないため、確認範囲は限られます。`],
	[/After lint passes, run the selected project bench (\S+?) with Icarus Verilog\./g, (b) => `リントが通った後、選択したプロジェクトベンチ ${b} を Icarus Verilog で実行します。`],
	[/The user chose the child definition (\S+) \((.+?)\); only (\S+?) may change\./g, (m, p, f) => `ユーザーが子定義 ${m}（${p}）を選びました。変更してよいのは ${f} だけです。`],
	[/(\S+) stays the build top\. The same definition is also used by (.+?), which this change affects\./g, (b, s) => `ビルドトップは ${b} のままです。同じ定義は ${s} でも使われており、この変更の影響を受けます。`],
	[/(\S+) stays the build top\./g, (b) => `ビルドトップは ${b} のままです。`],
	[/Also used by (.+?)\./g, (s) => `${s} でも使われています。`],
	[/Only the override of (.+?) may change\. (.+?) keep their values\./g, (o, k) => `変更してよいのは ${o} の上書き値だけです。${k.split(" and ").join("、")} の値は変わりません。`],
	[/Changing (\S+) affects every instance: (.+)\.$/g, (m, l) => `${m} を変更すると、すべてのインスタンスに影響します: ${l}。`],
	[/The project has no self-checking simulation bench, so preserved behavior is not checked\./g, () => "プロジェクトに自己チェック型のシミュレーションベンチがないため、既存の動作が保たれるかは確認しません。"],
	[/Contract: (\S+) must hold (\d+) words \(from (the request|its parameters)\)\./g, (m, n, src) => `契約: ${m} は ${n} ワードを保持する必要があります（${src === "the request" ? "依頼から" : "パラメータから"}）。`],
	[/A bench shows the reported problem only if the harness monitor's samples of (\S+), judged by an independent reference queue, disagree with that capacity before the bench's own failure\./g,
		(m) => `ベンチが報告された問題を示したとみなすのは、独立した参照キューで判定したハーネスモニターの ${m} のサンプルが、ベンチ自身の失敗より前にその容量と食い違う場合だけです。`],
	[/A bench that drains the queue or contradicts the contract goes back to the bench writer; no RTL is changed\./g, () => "キューを空にするベンチや契約と矛盾するベンチはベンチ作成者に戻し、RTL は変更しません。"],
	[/A project bench that already fails on the unmodified design is recorded at the baseline and must pass after the repair\./g, () => "変更前の設計ですでに失敗しているプロジェクトベンチはベースラインで記録し、修正後には合格する必要があります。"],
	[/The request allows existing evidence only: no reproducer is written\./g, () => "この依頼は既存の証拠だけを認めているため、再現ベンチは書きません。"],
	[/A project bench must show the reported problem on the unmodified design at the baseline, by the same rules as a reproducer, or the task stops before any edit\./g,
		() => "再現ベンチと同じ基準で、ベースライン時に変更前の設計で報告された問題をプロジェクトベンチが示さなければ、編集前にタスクを停止します。"],
	[/That bench then decides acceptance\./g, () => "その場合、そのベンチで受け入れを判定します。"],
	[/If a project bench shows the reported problem on the unmodified design at the baseline, by the same rules as a reproducer, no reproducer is written and that bench decides acceptance\./g,
		() => "再現ベンチと同じ基準で、ベースライン時にプロジェクトベンチが変更前の設計で報告された問題を示した場合は、再現ベンチを書かず、そのベンチで受け入れを判定します。"],
	[/Otherwise a separate worker writes the reproducer\./g, () => "そうでない場合は、別のワーカーが再現ベンチを書きます。"],
	[/Before any repair, the reproducer must fail on the unmodified design with a reported mismatch that names the reported signal and gives expected and observed values\./g,
		() => "修正の前に、再現ベンチは変更前の設計で失敗し、報告された信号名と期待値・観測値を含む不一致を報告する必要があります。"],
	[/If it passes, does not compile, cannot run, never drives the design or only reads unknown values, no RTL is edited\./g,
		() => "合格した場合、コンパイルできない場合、実行できない場合、設計を一度も駆動しない場合、不定値しか読まない場合は、RTL を編集しません。"],
	[/Adding a module needs Vivado\. Without it the task stops after simulation, keeps the candidate for review and offers no apply\./g,
		() => "モジュールの追加には Vivado が必要です。Vivado がない場合は、シミュレーション後に停止し、候補をレビュー用に残し、適用は提案しません。"],
	[/The request also mentions software \((.+?)\)\. This route edits HDL only, so the software half is not changed or tested, and the task is not complete without it\./g,
		(s) => `依頼はソフトウェア（${s}）にも触れています。このルートは HDL だけを編集するため、ソフトウェア側は変更もテストもされず、それなしではタスクは完了しません。`],
	[/No simulation runs\./g, () => "シミュレーションは実行しません。"],
	[/Simulation uses Icarus Verilog\./g, () => "シミュレーションには Icarus Verilog を使います。"],
	[/Vivado runs the project's own (synthesis run|synthesis and implementation runs) on the candidate copy; without Vivado the build check reports unavailable and the task is not verified\./g,
		(r) => `Vivado が候補コピー上でプロジェクト自身の${r === "synthesis run" ? "合成 run" : "合成とインプリメンテーションの run"}を実行します。Vivado がない場合、ビルドチェックは利用不可と報告し、タスクは検証されません。`],
	[/Implementation and timing are not run\./g, () => "インプリメンテーションとタイミング確認は実行しません。"],
	[/Synthesis, implementation and timing are not run by this task\./g, () => "このタスクでは合成、インプリメンテーション、タイミング確認は実行しません。"],
	[/IP and block designs are not simulated locally\./g, () => "IP とブロックデザインはローカルではシミュレーションしません。"],
	[/Ruled out by the request: (.+?)\. /g, (l) => `依頼により除外: ${stages(l)}。`],
	[/The build check refuses those stages and fails if Vivado writes a bitstream it was not approved to write\./g, () => "ビルドチェックはそれらの段階を拒否し、承認されていないビットストリームを Vivado が書き出した場合は失敗します。"],
	[/No step runs it\./g, () => "それを実行するステップはありません。"],
	[/Lint runs first, then the selected existing simulation\. No editing worker, synthesis, implementation, bitstream or apply runs\./g,
		() => "最初にリントを実行し、その後で選択した既存のシミュレーションを実行します。編集ワーカー、合成、インプリメンテーション、ビットストリーム生成、適用は実行しません。"],
	[/Lint only: nothing is compiled, simulated, synthesized or edited, and nothing is offered for apply\./g, () => "リントのみ: コンパイル、シミュレーション、合成、編集は行わず、適用も提案しません。"],
	[/Lint does not show that the design works\./g, () => "リントは設計が正しく動くことを示すものではありません。"],
	[/If Vivado is not installed, lint is reported as unavailable and the task does not pass\./g, () => "Vivado がインストールされていない場合、リントは利用不可と報告され、タスクは合格しません。"],
	[/No other linter runs in its place\./g, () => "代わりに別のリンターを実行することはありません。"],
	[/If the configured Verilator is not installed, lint is reported as unavailable and the task does not pass\./g, () => "設定された Verilator がインストールされていない場合、リントは利用不可と報告され、タスクは合格しません。"],
	[/Built-in checks launch no process\./g, () => "組み込みチェックはプロセスを起動しません。"],
	[/The harness cannot generate the reproducer bench for (\S+) \((.+?)\), so a separate worker writes the whole bench\./g, (m, r) => `ハーネスは ${m} の再現ベンチを生成できない（${r}）ため、別のワーカーがベンチ全体を書きます。`],
	[/findings from "(.+?)" go to the repair worker only, as unconfirmed context\. They do not change what may be edited, the checks or approvals\./g,
		(t) => `「${t}」の調査結果は未確認の参考情報として修正ワーカーにだけ渡します。編集してよい範囲、チェック、承認は変わりません。`],
	[/^The result is not verified and is not offered for apply\. Continuing later runs the rest on the same candidate\.$/g, () => "結果は検証されず、適用も提案されません。後で続行すると、同じ候補で残りを実行します。"],
	[/^The checks run on an isolated copy\. Nothing is edited, published or applied\.$/g, () => "チェックは分離したコピーで実行します。編集、公開、適用は行いません。"],
	[/^The open project is not changed\. Verified results are published as a separate candidate snapshot\.$/g, () => "開いているプロジェクトは変更しません。検証済みの結果は別の候補スナップショットとして公開します。"],
	[/^Not verified: the required checks did not all pass on the final revision\.$/g, () => "未検証: 最終リビジョンで必須チェックがすべては合格しませんでした。"],
	[/^Not applied to the open project\. Applying the change needs the user's approval\.$/g, () => "開いているプロジェクトには適用していません。変更を適用するにはユーザーの承認が必要です。"],
];

/** The Japanese form of a Factory plan or result: harness sentences translated, everything else verbatim. */
export function factoryTextJa(text: string): string {
	return text.split("\n").map((line) => {
		let out = line;
		for (const [pattern, render] of LINES) {
			const m = pattern.exec(out);
			if (m) { out = render(...m.slice(1)); break; }
		}
		for (const [pattern, render] of SENTENCES) out = out.replace(pattern, (...m) => render(...(m.slice(1, -2) as string[])));
		// A translated sentence followed by a space joins the next one; Japanese needs no space after 。
		return out.replace(/。 (?=[^\x00-\x7F])/g, "。");
	}).join("\n");
}
