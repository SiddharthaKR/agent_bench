import { t } from "./i18n.ts";
// User settings, opened from the gear at the bottom of the left bar (a small menu, like VS Code's).
// Saved per user in browser storage ("ab.settings"); the desktop app keeps it in its own profile.
import { useEffect, useRef, useState } from "react";
import { CloudSettingsControls } from "./cloud-settings.tsx";
import { ConnectorSettingsControls } from "./connector-settings.tsx";

export interface Settings {
	/** Live thinking while the agent works, and the folded "Thinking" above answers. */
	showThinking: boolean;
	renderMarkdown: boolean;
	/** Chips above the chat box that send the open file and the selection with each message. */
	contextChips: boolean;
	/** Show optional chat extras: + Session context and per-answer Add to notes. */
	chatExtras: boolean;
	/** The Try on both button: send one message to two model servers side by side and compare. */
	tryOnBoth: boolean;
	/** Folder names stay pinned at the top of the file tree while you scroll inside them. */
	stickyFolders: boolean;
	/** Include IP pinouts in the first prompt for the fpga agent when Vivado is configured. */
	ipPins: boolean;
	/** Run a quick compile check after the fpga agent saves a Verilog or SystemVerilog file. */
	compileAfterEdit: boolean;
	/** Show the Open in GTKWave button in the wave view header when GTKWave is installed. */
	gtkwaveButton: boolean;
	/** Show the Open in Wireshark button on capture results when Wireshark is installed and the pcap is fetched. */
	wiresharkButton: boolean;
	/** The Guide button and all beginner tutorials (AGENT_BENCH_GUIDES=off still wins). */
	guides: boolean;
	/** Load .agentbench/NOTES.md into new sessions. */
	loadNotes: boolean;
	/** Add an automatically detected project profile and source map to new coding sessions. */
	projectContext: boolean;
	/** Give the agent one reminder to run a check after changing source code. */
	verifyAfterEdit: boolean;
	/** RV6: offer tcl_check, which runs an agent-written .tcl script in Tcl's safe mode against a sample report. Off by default. */
	tclCheck: boolean;
	/** Show the Verification card (checks run, verdict, repro) after edits and runs. Off by default. */
	verificationCard: boolean;
	/** Maximum character length for .agentbench/NOTES.md. */
	notesLimit: 4000 | 8000 | 16000;
	/** Summarize long Xilinx/Vivado command logs and save the full log to .agentbench/logs/. */
	vivadoLogDigest: boolean;
	/** Show confirmed error-library hints under failing checks (a database of known errors and fixes). */
	errorLibraryHints: boolean;
	/** Propose error-library candidates when a failed check is followed by a passing one. */
	collectErrorCandidates: boolean;
	/** Ask for approval before every host_run and host_start command, including measurement commands. */
	askRemote: boolean;
	/** Use a configured draft model on compatible LM Studio servers. */
	speculativeDecoding: boolean;
	/** After 2 failed checks in one run, switch to the next reachable server in the escalate list. */
	escalate: boolean;
	theme: "dark" | "light";
}

export const DEFAULT_SETTINGS: Settings = { showThinking: true, renderMarkdown: true, contextChips: true, chatExtras: false, tryOnBoth: false, stickyFolders: true, ipPins: true, compileAfterEdit: false, vivadoLogDigest: true, errorLibraryHints: true, collectErrorCandidates: true, gtkwaveButton: true, wiresharkButton: true, askRemote: false, speculativeDecoding: false, escalate: false, guides: true, loadNotes: true, projectContext: true, verifyAfterEdit: true, tclCheck: false, verificationCard: false, notesLimit: 4000, theme: "dark" };

const KEY = "ab.settings";

/** Reads saved settings; anything missing or of the wrong type falls back to the default. */
export function parseSettings(saved: string | null, oldTheme: string | null): Settings {
	let raw: Record<string, unknown> = {};
	try { raw = saved ? JSON.parse(saved) as Record<string, unknown> : {}; } catch { raw = {}; }
	const settings = { ...DEFAULT_SETTINGS };
	for (const key of ["showThinking", "renderMarkdown", "contextChips", "chatExtras", "tryOnBoth", "stickyFolders", "ipPins", "compileAfterEdit", "vivadoLogDigest", "errorLibraryHints", "collectErrorCandidates", "gtkwaveButton", "wiresharkButton", "askRemote", "speculativeDecoding", "escalate", "guides", "loadNotes", "projectContext", "verifyAfterEdit", "tclCheck", "verificationCard"] as const) if (typeof raw[key] === "boolean") settings[key] = raw[key];
	if (raw.notesLimit === 4000 || raw.notesLimit === 8000 || raw.notesLimit === 16000) settings.notesLimit = raw.notesLimit;
	const theme = raw.theme ?? oldTheme;
	if (theme === "dark" || theme === "light") settings.theme = theme;
	return settings;
}

function read(key: string): string | null {
	try { return localStorage.getItem(key); } catch { return null; }
}

export function useSettings() {
	const [settings, setSettings] = useState<Settings>(() => parseSettings(read(KEY), read("ab.theme")));
	const change = (patch: Partial<Settings>) => setSettings((previous) => {
		const next = { ...previous, ...patch };
		try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* storage off: lasts this visit */ }
		return next;
	});
	return { settings, change };
}

export function SettingsMenu({ settings, change, guidesAllowed, onScanModels, modelsLoading = false, initiallyOpen = false }: {
	settings: Settings;
	change: (patch: Partial<Settings>) => void;
	/** False when AGENT_BENCH_GUIDES=off: the guides switch is not offered. */
	guidesAllowed: boolean;
	/** Re-read the selected LM Studio server's live model list. */
	onScanModels?: () => void;
	modelsLoading?: boolean;
	initiallyOpen?: boolean;
}) {
	const [open, setOpen] = useState(initiallyOpen);
	// Placed against the window (the left bar scrolls and would cut off a menu inside it).
	const [place, setPlace] = useState<{ left: number; bottom: number }>({ left: 56, bottom: 8 });
	const root = useRef<HTMLDivElement>(null);
	useEffect(() => {
		if (!open) return;
		const onDown = (event: MouseEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
		const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false); };
		document.addEventListener("mousedown", onDown);
		document.addEventListener("keydown", onKey);
		return () => { document.removeEventListener("mousedown", onDown); document.removeEventListener("keydown", onKey); };
	}, [open]);
	const toggle = (key: "showThinking" | "renderMarkdown" | "contextChips" | "chatExtras" | "tryOnBoth" | "stickyFolders" | "ipPins" | "compileAfterEdit" | "vivadoLogDigest" | "errorLibraryHints" | "collectErrorCandidates" | "gtkwaveButton" | "wiresharkButton" | "askRemote" | "speculativeDecoding" | "escalate" | "guides" | "loadNotes" | "projectContext" | "verifyAfterEdit" | "tclCheck" | "verificationCard", label: string, help: string) =>
		<label className="settings-item" title={t(help)}>
			<input type="checkbox" checked={settings[key]} onChange={(event) => change({ [key]: event.target.checked })} />
			<span>{t(label)}</span>
		</label>;
	return <div className="settings" ref={root}>
		<button type="button" className="btn btn-ghost" title={t("Settings")} aria-label={t("Settings")} aria-controls={open ? "settings-panel" : undefined} aria-expanded={open} onClick={(event) => {
			const rect = event.currentTarget.getBoundingClientRect();
			setPlace({ left: rect.right + 6, bottom: Math.max(8, window.innerHeight - rect.bottom) });
			setOpen(!open);
		}}>
			<svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round"><circle cx="12" cy="12" r="3" /><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1L7 17M17 7l2.1-2.1" /></svg>
		</button>
		{open && <section id="settings-panel" className="settings-menu settings-panel" aria-label={t("Settings")} style={{ ...place, maxWidth: `calc(100vw - ${place.left + 8}px)`, maxHeight: `calc(100dvh - ${place.bottom + 8}px)` }}>
			<div className="settings-head">{t("Settings")}</div>
			<details name="settings-category" className="settings-category">
				<summary>{t("Appearance")}</summary>
				<div className="settings-category-items">
					<label className="settings-item settings-theme">
						<span>{t("Theme")}</span>
						<select className="input" value={settings.theme} onChange={(event) => change({ theme: event.target.value as Settings["theme"] })}>
							<option value="dark">{t("Dark")}</option>
							<option value="light">{t("Light")}</option>
						</select>
					</label>
					{toggle("stickyFolders", "Sticky folder rows", "Keep folder names pinned at the top of the file tree while you scroll inside them.")}
					{guidesAllowed && toggle("guides", "Beginner guides", "Show the Guide and the workflow, network and RTL tutorials.")}
				</div>
			</details>
			<details name="settings-category" className="settings-category">
				<summary>{t("Chat")}</summary>
				<div className="settings-category-items">
					{toggle("showThinking", "Show model thinking", "Show what the model thinks, live while it works and folded above each answer.")}
					{toggle("renderMarkdown", "Render Markdown", "Format agent answers using Markdown.")}
					{toggle("contextChips", "Send open file and selection", "Show chips above the chat box and send the open file's path and any selected lines with each message.")}
					{toggle("chatExtras", "Chat context and per-answer notes", "Show + Session in the chat composer and Add to notes under each AI answer. + Session sends a selected earlier chat's summary once with your next message. Off by default.")}
					{toggle("tryOnBoth", "Try on both", "Show the Try on both button by Send: it sends one message to two model servers at once and shows both answers side by side, to compare models. Off by default.")}
				</div>
			</details>
			<details name="settings-category" className="settings-category">
				<summary>{t("Project context")}</summary>
				<div className="settings-category-items">
					{toggle("projectContext", "Automatic project understanding", "Detect languages, build systems, important files, checks and a compact source map for each new coding session. Turn off to keep the prompt minimal.")}
					{toggle("loadNotes", "Load project notes in new sessions", "Include .agentbench/NOTES.md in the prompt when starting a new session.")}
					<label className="settings-item settings-theme">
						<span>{t("Notes limit")}</span>
						<select className="input" value={settings.notesLimit} onChange={(event) => change({ notesLimit: Number(event.target.value) as Settings["notesLimit"] })}>
							<option value={4000}>4000</option>
							<option value={8000}>8000</option>
							<option value={16000}>16000</option>
						</select>
					</label>
				</div>
			</details>
			<details name="settings-category" className="settings-category">
				<summary>{t("FPGA and verification")}</summary>
				<div className="settings-category-items">
					{toggle("verifyAfterEdit", "Verify source edits", "After source code changes, remind the agent once to run a relevant test, build, lint, compile or simulation. Turn off to allow edit-only turns without a reminder.")}
					{toggle("verificationCard", "Verification cards", "Show the Verification card (checks run, verdict, repro) under turns, traces, workflows and evals. Off by default.")}
					{toggle("ipPins", "IP pins up front", "Include IP pinouts in the first prompt for the fpga agent when Vivado is configured.")}
					{toggle("tclCheck", "Safe Tcl check", "Offer the tcl_check tool: it runs a .tcl script the agent wrote in Tcl's safe mode (no programs, network, other files or writes; 10 s limit) against a sample timing report, to check its plain-Tcl part. Scripts that call Vivado commands are reported as not checkable here. Needs tclsh. Off by default.")}
					{toggle("compileAfterEdit", "Compile after every edit", "Run a quick compile check after the fpga agent saves a Verilog or SystemVerilog file. Off by default; it did not help in a quick measurement.")}
					{toggle("vivadoLogDigest", "Vivado log digest", "Summarize long Xilinx/Vivado command logs and save the full log to .agentbench/logs/.")}
					{toggle("errorLibraryHints", "Error library hints", "Add up to two short hints from the error library (known error patterns and fixes collected from earlier runs) under a failing check. On by default, including for factory workflows, where timing hints (late, early, stuck, x after reset) are read from the bench's mismatch lines. Off: no library hints; the built-in compile and simulation hints stay.")}
					{toggle("collectErrorCandidates", "Collect error candidates", "When a failed check is followed by a passing one, save a candidate entry in the error library. Candidates are never shown as hints until a fresh run confirms them.")}
					{toggle("gtkwaveButton", "GTKWave button", "Show the Open in GTKWave button in the wave viewer when GTKWave is installed.")}
				</div>
			</details>
			<details name="settings-category" className="settings-category">
				<summary>{t("Models")}</summary>
				<div className="settings-category-items">
					{onScanModels && <button type="button" className="btn settings-item" disabled={modelsLoading} onClick={onScanModels}>{t(modelsLoading ? "Scanning LM Studio models…" : "Scan LM Studio models")}</button>}
					{toggle("speculativeDecoding", "Speculative decoding when compatible", "Use a configured draft model on compatible LM Studio servers.")}
					{toggle("escalate", "Escalate to a bigger model", "After 2 failed checks in one run, switch to the next reachable server in the agent or step's escalate list. Off by default.")}
				</div>
			</details>
			<details name="settings-category" className="settings-category">
				<summary>{t("Network and remote")}</summary>
				<div className="settings-category-items">
					{toggle("wiresharkButton", "Wireshark button", "Show the Open in Wireshark button on capture results when Wireshark is installed.")}
					{toggle("askRemote", "Ask before every remote command", "Ask for approval before every host_run and host_start command, including measurement commands.")}
				</div>
			</details>
			<details name="settings-category" className="settings-category">
				<summary>{t("Cloud helper")}</summary>
				<div className="settings-category-items">
					<CloudSettingsControls />
				</div>
			</details>
			<details name="settings-category" className="settings-category">
				<summary>{t("Connectors")}</summary>
				<div className="settings-category-items">
					<ConnectorSettingsControls />
				</div>
			</details>
		</section>}
	</div>;
}
