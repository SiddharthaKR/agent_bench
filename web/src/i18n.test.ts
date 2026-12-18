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
