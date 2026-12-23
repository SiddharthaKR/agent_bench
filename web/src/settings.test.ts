import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS, parseSettings, SettingsMenu } from "./settings.tsx";

it("starts with optional chat extras off, and keeps only known, well-typed values", () => {
	expect(DEFAULT_SETTINGS).toEqual({ showThinking: true, renderMarkdown: true, contextChips: true, chatExtras: false, tryOnBoth: false, stickyFolders: true, ipPins: true, compileAfterEdit: false, vivadoLogDigest: true, errorLibraryHints: true, collectErrorCandidates: true, gtkwaveButton: true, wiresharkButton: true, askRemote: false, speculativeDecoding: false, escalate: false, guides: true, loadNotes: true, projectContext: true, verifyAfterEdit: true, tclCheck: false, verificationCard: false, notesLimit: 4000, theme: "dark" });
	expect(parseSettings('{"speculativeDecoding":true}', null).speculativeDecoding).toBe(true);
	expect(parseSettings('{"speculativeDecoding":"yes"}', null).speculativeDecoding).toBe(false);
	expect(parseSettings('{"gtkwaveButton":false}', null).gtkwaveButton).toBe(false);
	expect(parseSettings('{"wiresharkButton":false}', null).wiresharkButton).toBe(false);
	expect(parseSettings('{"ipPins":false,"compileAfterEdit":true}', null)).toMatchObject({ ipPins: false, compileAfterEdit: true });
	expect(parseSettings('{"ipPins":"no","compileAfterEdit":0}', null)).toMatchObject({ ipPins: true, compileAfterEdit: false });
	expect(parseSettings('{"projectContext":false,"verifyAfterEdit":false}', null)).toMatchObject({ projectContext: false, verifyAfterEdit: false });
	expect(parseSettings('{"tclCheck":true}', null).tclCheck).toBe(true);
	expect(parseSettings('{"tclCheck":"on"}', null).tclCheck).toBe(false);
	expect(parseSettings('{"renderMarkdown":false}', null).renderMarkdown).toBe(false);
	expect(parseSettings('{"renderMarkdown":"off"}', null).renderMarkdown).toBe(true);
	expect(parseSettings('{"chatExtras":true}', null).chatExtras).toBe(true);
	expect(parseSettings('{"chatExtras":"yes"}', null).chatExtras).toBe(false);
	expect(parseSettings(null, null)).toEqual(DEFAULT_SETTINGS);
	expect(parseSettings('{"showThinking":false,"theme":"light","junk":1,"guides":"no"}', null)).toEqual({ ...DEFAULT_SETTINGS, showThinking: false, theme: "light" });
	expect(parseSettings('{"loadNotes":false,"notesLimit":8000}', null)).toEqual({ ...DEFAULT_SETTINGS, loadNotes: false, notesLimit: 8000 });
	expect(parseSettings('{"notesLimit":16000}', null)).toEqual({ ...DEFAULT_SETTINGS, notesLimit: 16000 });
	expect(parseSettings('{"notesLimit":5000,"loadNotes":"yes"}', null)).toEqual(DEFAULT_SETTINGS);
	expect(parseSettings('{"escalate":true}', null).escalate).toBe(true);
	expect(parseSettings('{"escalate":"yes"}', null).escalate).toBe(false);
	expect(parseSettings("not json", null)).toEqual(DEFAULT_SETTINGS);
	// The old theme choice (ab.theme) is kept when settings were never saved.
	expect(parseSettings(null, "light").theme).toBe("light");
});

it("renders a compact settings panel with initially collapsed categories", () => {
	const closed = renderToStaticMarkup(createElement(SettingsMenu, { settings: DEFAULT_SETTINGS, change: () => {}, guidesAllowed: true }));
	expect(closed).toContain('aria-label="Settings"');
	expect(closed).toContain('aria-expanded="false"');
	const open = renderToStaticMarkup(createElement(SettingsMenu, { settings: DEFAULT_SETTINGS, change: () => {}, guidesAllowed: true, initiallyOpen: true }));
	for (const text of ["Show model thinking", "Send open file and selection", "Chat context and per-answer notes", "Sticky folder rows", "Beginner guides", "Load project notes in new sessions", "Notes limit", "Theme"]) expect(open).toContain(text);
	expect(open).toContain("Render Markdown");
	expect(open.match(/<details name="settings-category" class="settings-category">/g)).toHaveLength(8);
	for (const category of ["Appearance", "Chat", "Project context", "FPGA and verification", "Models", "Network and remote", "Cloud helper", "Connectors"]) {
		expect(open).toContain(`<summary>${category}</summary>`);
	}
	for (const text of ["Automatic project understanding", "Verify source edits", "IP pins up front", "Compile after every edit", "Off by default; it did not help in a quick measurement.", "Vivado log digest", "GTKWave button", "Wireshark button", "Ask before every remote command", "Speculative decoding when compatible", "Escalate to a bigger model"]) expect(open).toContain(text);
	expect(open).toContain("Safe Tcl check");
	expect(open).toContain("Cloud helper");
	expect(open).toContain("Cloud provider");
	expect(open).toContain("Edit redaction list");
	expect(open).toContain("SearXNG URL");
	expect(open).toContain("Proxy for web_fetch");
	// AGENT_BENCH_GUIDES=off removes the guides switch.
	expect(renderToStaticMarkup(createElement(SettingsMenu, { settings: DEFAULT_SETTINGS, change: () => {}, guidesAllowed: false, initiallyOpen: true }))).not.toContain("Beginner guides");
});

it("keeps error library hints on unless the user saved an explicit off", () => {
	expect(parseSettings(null, null).errorLibraryHints).toBe(true);
	expect(parseSettings("{}", null).errorLibraryHints).toBe(true);
	expect(parseSettings('{"errorLibraryHints":"no"}', null).errorLibraryHints).toBe(true);
	expect(parseSettings('{"errorLibraryHints":false}', null).errorLibraryHints).toBe(false);
});

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });

it("labels the connectors section and SearXNG URL field in Japanese", async () => {
	vi.resetModules();
	vi.stubGlobal("window", { location: { search: "?lang=ja" } });
	const { SettingsMenu: JaSettingsMenu, DEFAULT_SETTINGS: defaults } = await import("./settings.tsx");
	const open = renderToStaticMarkup(createElement(JaSettingsMenu, { settings: defaults, change: () => {}, guidesAllowed: true, initiallyOpen: true }));
	expect(open).toContain("<summary>コネクター</summary>");
	expect(open).toContain("SearXNG の URL");
	expect(open).toContain("web_fetch 用プロキシ");
	expect(open).toContain("Tcl の安全チェック");
	expect(open).toContain("tcl_check ツールを使えるようにします。");
	expect(open).not.toContain(">Safe Tcl check");
	expect(open).toContain("保存");
	for (const text of ["<summary>ネットワークとリモート</summary>", "<summary>クラウド支援</summary>", "GTKWave ボタン", "Wireshark ボタン", "対応時に投機的デコードを使用", "大きいモデルに切り替え", "リモートコマンドの前に毎回確認", "クラウドの提供元", "伏せ字リストを編集"]) expect(open).toContain(text);
	for (const text of ["Network and remote", "Cloud helper", "GTKWave button", "Edit redaction list"]) expect(open).not.toContain(`>${text}`);
});
