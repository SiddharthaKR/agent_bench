import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
vi.mock("./eval-plugin.ts", () => ({ getEvalPlugin: () => null }));

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });

it.each(["en", "ja"] as const)("renders the %s edition without translating project or model text", async language => {
	vi.resetModules();
	vi.stubGlobal("window", { location: { search: language === "ja" ? "?lang=ja" : "" } });
	const { t, localizedView, readUiLanguage } = await import("./i18n.ts");
	expect(readUiLanguage("?lang=ja")).toBe("ja");
	expect(readUiLanguage("?lang=invalid")).toBe("en");
	expect(t("Save")).toBe(language === "ja" ? "保存" : "Save");
	for (const label of ["New session", "+ Add", "Build", "Create Vivado/Vitis examples", "Setup:", "Unnamed agent", "tools", "skills", "of"]) expect(t(label) === label).toBe(language === "en");
	expect(t("/project/Save.sv")).toBe("/project/Save.sv");
	expect(localizedView("workflows")).toBe(language === "ja" ? "work" : "workflows");
	const { App } = await import("./App.tsx");
	const html = renderToStaticMarkup(createElement(App));
	expect(html).toContain(language === "ja" ? 'aria-label="作業"' : 'aria-label="Work"');
	expect(html).toContain(language === "ja" ? 'aria-label="エージェント"' : 'aria-label="Agents"');
	expect(html).toContain(language === "ja" ? 'aria-label="トレース"' : 'aria-label="Trace"');
	if (language === "ja") expect(html).not.toContain('aria-label="Workflows"');
	else expect(html).toContain('aria-label="Workflows"');
	const { Feed } = await import("./work/Feed.tsx");
	const { HandoffDialog } = await import("./work/HandoffDialog.tsx");
	const returnDialog = renderToStaticMarkup(createElement(HandoffDialog, { task: "Inspect rtl/top.sv", findings: "Candidate only; apply declined.", returning: true, onOpen: () => {}, onClose: () => {} }));
	expect(returnDialog).toContain(language === "ja" ? "元のエージェントのチャットで開く" : "Open in originating Agent chat");
	expect(returnDialog).toContain("rtl/top.sv");
	expect(returnDialog).toContain("Candidate only; apply declined.");
	const returnReply = renderToStaticMarkup(createElement(Feed, { item: { type: "agent", id: "result", text: "Candidate only", thinking: "" }, answer: async () => {}, waiting: false, onSendToAgent: () => {} }));
	expect(returnReply).toContain(language === "ja" ? "結果をエージェントに戻す" : "Bring result back to Agent");
	const reply = renderToStaticMarkup(createElement(Feed, { item: { type: "agent", id: "a", text: "Save", thinking: "" }, answer: async () => {}, waiting: false, renderMarkdown: false }));
	expect(reply).toContain('class="work-agent">Save</div>');
	for (const verification of ["failed", "stale", "incomplete", "passed"] as const) {
		const card = renderToStaticMarkup(createElement(Feed, {
			item: { type: "walkthrough", id: "w", files: [{ path: "Save.sv", added: 1, removed: 0 }], checks: [{ tool: "compile", target: "Save.sv", passed: false }, { tool: "compile", target: "Save.sv", passed: true }], verification, modelCalls: 1, toolCalls: 2, seconds: 1 },
			answer: async () => {}, waiting: false, onProposeSkill: async () => ({ name: "rule", description: "rule", text: "rule" }),
		}));
		expect(card.includes(t("Propose a skill"))).toBe(verification === "passed");
		expect(card).toContain("Save.sv");
	}
	const { ToolsCard } = await import("./agents/AgentsScreen.tsx");
	const tools = renderToStaticMarkup(createElement(ToolsCard, { tools: [{ name: "Save", summary: "Save", enabled: true }], onChange: () => {} }));
	expect(tools).toContain(language === "ja" ? "無効化" : "Disable");
	expect(tools).toContain('agents-tool">Save</span>');
	const { KnowledgeCard } = await import("./agents/KnowledgeCard.tsx");
	const knowledge = renderToStaticMarkup(createElement(KnowledgeCard, { toolEnabled: true, toolAvailable: true, onToolChange: () => {} }));
	expect(knowledge).toContain(language === "ja" ? "<h2>ナレッジ</h2>" : "<h2>Knowledge</h2>");
	expect(knowledge).toContain(language === "ja" ? "+ 新規ドキュメント" : "+ New document");
	expect(knowledge).toContain(language === "ja" ? "ファイルをアップロード" : "Upload files");
	expect(knowledge).toContain(">knowledge_search</span>");
	expect(knowledge).toContain(language === "ja" ? "検索の設定" : "Search settings");
	const { agentTagText } = await import("./agents/KnowledgeCard.tsx");
	const agentList = [{ id: "fpga", name: language === "ja" ? "FPGA エージェント" : "FPGA agent" }, { id: "general", name: "General" }];
	expect(agentTagText([], agentList)).toBe(language === "ja" ? "すべてのエージェント" : "All agents");
	expect(agentTagText(["fpga", "general"], agentList)).toBe(language === "ja" ? "対象：FPGA エージェント、General" : "Only for: FPGA agent, General");
	const { KnowledgeSearchSettings, embedStatusText } = await import("./agents/KnowledgeSettings.tsx");
	expect(renderToStaticMarkup(createElement(KnowledgeSearchSettings, {}))).toContain(language === "ja" ? "検索方法：キーワードのみ" : "Search: keywords only");
	expect(embedStatusText({ server: "local", model: "nomic-embed-text", embedded: 3, total: 13, running: true })).toBe(language === "ja" ? "埋め込み中… 13 件中 3 件" : "Embedding… 3 of 13 documents");
	expect(embedStatusText({ server: "local", model: "nomic-embed-text", embedded: 13, total: 13, running: false })).toBe(language === "ja" ? "13 件中 13 件を nomic-embed-text で埋め込み済み。" : "Embedded 13 of 13 documents with nomic-embed-text.");
	if (language === "ja") {
		const { ja } = await import("./ja.ts");
		const fs = await import("node:fs");
		const source = ["./agents/KnowledgeCard.tsx", "./agents/KnowledgeSettings.tsx"].map((file) => fs.readFileSync(new URL(file, import.meta.url), "utf8")).join("\n");
		const labels = [...source.matchAll(/\bt\("([^"]+)"\)/g)].map((m) => m[1]!);
		expect(labels.length).toBeGreaterThan(25);
		expect(labels.filter((label) => !ja[label])).toEqual([]);
		const { tMessage } = await import("./i18n.ts");
		expect(tMessage('"x.png" is not a text document. Use one of: .md, .txt.')).toBe("「x.png」はテキストのドキュメントではありません。使える拡張子: .md, .txt");
		// Every sentence the library and its embedding code can send to the card has a Japanese form.
		const serverMessages = [
			'"scan.pdf" has no text to search. It may be scanned images.', '"a.pdf" is a PDF. Upload the PDF file; its text cannot be edited here.',
			'"a.pdf" is not a PDF.', '"a.pdf" is larger than 20 MB. Split it into smaller documents.', '"a.pdf" could not be read as a PDF.',
			"The embedding server local could not be reached.", "The embedding server local refused model m (HTTP 404). Choose an embedding model.",
			"Model chat did not return embeddings. Choose an embedding model.", "Model m returned vectors of different lengths.",
			"No document is embedded with m yet.", "Unknown knowledge setting.", "Choose an embedding model, or turn embedding search off.",
			"Choose an embedding model first.", 'No model server named "x" in config.json.',
			'"../x" is not an agent name.', "Give a document name and a list of agents.",
		];
		expect(serverMessages.filter((message) => tMessage(message) === message)).toEqual([]);
		expect(tMessage('"scan.pdf" has no text to search. It may be scanned images.')).toBe("「scan.pdf」には検索できる文字がありません。スキャンした画像の可能性があります。");
	}
	const { TraceScreen } = await import("./trace/TraceScreen.tsx");
	const traces = renderToStaticMarkup(createElement(TraceScreen, { config: { agents: [], servers: [], defaultFolder: "/project" }, agent: "one", server: "local", model: "model", folder: "/project", setFolder: () => {}, settings: (await import("./settings.tsx")).DEFAULT_SETTINGS, sessionId: "", visible: true }));
	expect(traces).toContain(language === "ja" ? "トレース" : "Trace");
});

it.each(["en", "ja"] as const)("renders the %s reasoning effort select with translated label and options", async language => {
	vi.resetModules();
	vi.stubGlobal("window", { location: { search: language === "ja" ? "?lang=ja" : "" } });
	const { EffortSelect } = await import("./work/EffortSelect.tsx");
	const html = renderToStaticMarkup(createElement(EffortSelect, { value: "", onChange: () => {} }));
	expect(html).toContain(language === "ja" ? 'aria-label="推論の強さ"' : 'aria-label="Reasoning effort"');
	for (const [value, en, ja] of [["", "Default", "既定"], ["low", "Low", "低"], ["medium", "Medium", "中"], ["high", "High", "高"], ["xhigh", "XHigh", "最高"]]) {
		expect(html).toContain(`<option value="${value}"${value === "" ? ' selected=""' : ""}>${language === "ja" ? ja : en}</option>`);
	}
});

it.each(["en", "ja"] as const)("sets the %s session prose preference only when opted in", async language => {
	vi.resetModules();
	vi.stubGlobal("window", { location: { search: language === "ja" ? "?lang=ja" : "" } });
	const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({ id: "s1" })));
	vi.stubGlobal("fetch", fetchMock);
	const { createSessionWithMode } = await import("./work/sessions.ts");
	await createSessionWithMode({ agent: "one", folder: "/project", server: "local", askFirst: true, mode: "act" });
	const body = JSON.parse(String(fetchMock.mock.calls[0]![1]!.body));
	expect(body.responseLanguage).toBe(language === "ja" ? "ja" : undefined);
	expect(body.askFirst).toBe(true);
});

it.each(["en", "ja"] as const)("shows %s display names for the shipped General and FPGA agents only", async language => {
	const { agentName } = await import("./i18n.ts");
	expect(agentName({ id: "general", name: "General" }, language)).toBe(language === "ja" ? "汎用エージェント" : "General");
	expect(agentName({ id: "fpga", name: "FPGA agent" }, language)).toBe(language === "ja" ? "FPGA エージェント" : "FPGA agent");
	expect(agentName({ id: "fpga", name: "My FPGA" }, language)).toBe("My FPGA");
	expect(agentName({ id: "gpu", name: "GPU agent" }, language)).toBe("GPU agent");
});

it("translates app messages that carry a path, and leaves other text verbatim", async () => {
	const { tMessage, t } = await import("./i18n.ts");
	const { commandStatusLabel } = await import("./work/project-commands.ts");
	const missing = "The folder C:\\work\\a b does not exist. Choose another folder in the Files panel.";
	expect(tMessage(missing, "en")).toBe(missing);
	expect(tMessage(missing, "ja")).toBe("フォルダー C:\\work\\a b が見つかりません。別のフォルダーを選んでください。");
	expect(tMessage("/old no longer exists, so the app opened /home/me instead.", "ja")).toBe("/old が見つからないため、/home/me を開きました。");
	expect(tMessage("Restored files to turn 2: 1 file", "ja")).toBe("ターン 2 の時点にファイルを復元しました：1 件");
	expect(tMessage("Restored files to turn 3: 4 files (kept 1 conflicted)", "ja")).toBe("ターン 3 の時点にファイルを復元しました：4 件（競合した 1 件は保持）");
	expect(tMessage("Restored chat to turn 2", "ja")).toBe("ターン 2 の時点にチャットを復元しました");
	expect(tMessage("Stopped by you.", "ja")).toBe("停止しました（ユーザー操作）。");
	expect(tMessage("Stopped by you.", "en")).toBe("Stopped by you.");
	expect(tMessage("error: counter.sv:12 does not exist", "ja")).toBe("error: counter.sv:12 does not exist");
	for (const status of ["pass", "fail", "warnings", "running", "not_run"] as const) expect(t(commandStatusLabel(status), "ja")).not.toBe(commandStatusLabel(status));
	for (const label of ["waiting…", "(last)", "draft on", "session", "Stopped."]) expect(t(label, "ja")).not.toBe(label);
});
