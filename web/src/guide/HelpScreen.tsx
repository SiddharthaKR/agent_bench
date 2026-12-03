import type { View } from "../navigation.ts";
import "./help.css";

type HelpSection = { id: string; title: string; summary: string; items: Array<{ label: string; text: string }> };

const sections: HelpSection[] = [
	{ id: "start", title: "Start here", summary: "The shortest path from opening a project to getting a useful result.", items: [
		{ label: "1. Choose a project folder", text: "In Work, select Choose folder. Everything the app reads, edits, and runs stays inside that project folder." },
		{ label: "2. Pick an agent and model", text: "The top bar chooses the model server, a currently loaded LM Studio model, and the agent instructions. General is for everyday coding; specialized agents add domain tools. After loading or unloading a model, use Settings → Scan LM Studio models." },
		{ label: "3. Ask, review, then run", text: "Describe the change in the chat. Keep Ask before edits and shell commands on while you learn. Approve only the changes and commands you understand." },
	] },
	{ id: "work", title: "Work: files, chat, and terminal", summary: "Your everyday project workspace.", items: [
		{ label: "Files", text: "Open a source file from the left list. New AI-created files replace the active editor tab after acceptance, so the editor does not fill with surprise tabs." },
		{ label: "Agent chat", text: "Tell the agent what outcome you want. The open file and selected lines can be sent as context. Act lets it work; Plan asks it to propose steps first." },
		{ label: "Project understanding", text: "New sessions can detect the project's languages, build systems, important files, commands, and a compact source map before the model starts. Turn Automatic project understanding off in Settings when you want a minimal prompt." },
		{ label: "Verification evidence", text: "After a source edit, the agent can be reminded once to run a relevant check. The turn summary says Verified, Check failed, Check is stale, or Not verified. Turn Verify source edits off for edit-only work." },
		{ label: "Approvals and YOLO", text: "Ask before edits and shell commands requests approval for each action. YOLO auto-approves this session's edit and command requests; normal questions still wait for you." },
		{ label: "Terminal, Problems, Output", text: "Terminal is your own shell. Problems collects recognized errors with file locations. Output keeps completed command output even when no problem was found." },
		{ label: "Commands", text: "Commands come from project.json and run in the opened project folder. Use them for an existing project's build, simulation, tests, or top-level target." },
	] },
	{ id: "workflows", title: "Workflows: repeatable runs", summary: "A saved sequence of agent and command steps.", items: [
		{ label: "Agent step", text: "Uses the selected model and tools. Ask it to change existing files, inspect a log, or explain a result." },
		{ label: "Command step", text: "Runs a custom command or a named command from project.json. It is ideal for your existing simulation, build, lint, or test target." },
		{ label: "Retry rule", text: "If a check fails, send the run back to an earlier agent step for a limited number of rounds. Otherwise it stops and shows the failure." },
		{ label: "Check your own design", text: "Pick Check my design — tell me if it fails (no AI), AI explains a failure (read-only, pauses), or AI fixes a failure (smallest fix, reruns checks); each runs sim, synth, and timing from project.json." },
		{ label: "Past runs", text: "Past runs are collapsed by default. Open one only when you want its read-only details; it appears below the current workflow." },
		{ label: "Examples and tutorials", text: "Use the built-in workflow tutorial to learn the editor. Network and RTL examples are safe starting points, but set their project paths and host names for your setup." },
	] },
	{ id: "hardware", title: "RTL, waveforms, and network tools", summary: "Tools for hardware-oriented projects, with optional external viewers.", items: [
		{ label: "RTL waveform", text: "A VCD file opened from Files becomes the Wave view. Select signals, zoom, and place a time cursor. Open in GTKWave appears only when GTKWave is installed and enabled in Settings." },
		{ label: "Your own top-level run", text: "For an existing project, add its build or simulation command to project.json, then run it from Commands or make it a workflow Command step. You do not need to generate a new RTL file." },
		{ label: "Network capture", text: "Configure hosts in config.local.json first. The network tutorial checks the plan, uses bounded captures, saves PCAPs, and can offer Open in Wireshark when available." },
		{ label: "Calculators", text: "The Calculators page provides number conversion, CRC, CORDIC, and MMCM helpers. Agents can use the same calculations as tools." },
	] },
	{ id: "evaluate", title: "Evals and reports", summary: "Measure one selected model or hardware setup without forcing a model-versus-model comparison.", items: [
		{ label: "Model and hardware", text: "Run the default performance workflow to record latency, token throughput, prefill, concurrency, and available hardware metrics for the selected server." },
		{ label: "Model quality", text: "Run the chosen benchmark tasks and inspect correct, wrong, failed, and skipped answers. Use saved history and reports to track a model over time." },
		{ label: "Reports", text: "Generate a report after runs to collect quality, timing, throughput, and hardware measurements for the selected model and configuration." },
	] },
	{ id: "trace", title: "Trace and troubleshooting", summary: "See what the model and tools actually did.", items: [
		{ label: "Trace", text: "Trace records model calls and tool calls from chats. Use the filters for session, agent, model, status, or text when a list is busy." },
		{ label: "When something fails", text: "Open the failed command output first, then Problems for a location. Keep the run result; it gives an agent the exact error without guessing." },
		{ label: "Missing artifact", text: "Refresh Files after an external tool changes the project. Workflow-created files refresh automatically after a current workflow finishes a step." },
	] },
	{ id: "settings", title: "Agents, skills, and settings", summary: "Change capabilities deliberately and keep sensitive actions visible.", items: [
		{ label: "Agents and skills", text: "Agents chooses instructions, enabled tools, skills, and MCP servers. Global skills can be enabled from the shared library without copying them into your project." },
		{ label: "Settings", text: "The gear scans the selected LM Studio server's loaded models and controls themes, Markdown, context chips, notes, tutorials, automatic project understanding, source-edit verification, waveform/Wireshark buttons, remote-command approval, and model escalation." },
		{ label: "Chat notes", text: "Chat context and per-answer notes is off by default. Turn it on in Settings to add a prior session or an individual AI answer to project notes." },
	] },
];

export function HelpScreen({ onView }: { onView: (view: Exclude<View, "help" | "evals">) => void }) {
	return <div className="help-screen">
		<header className="help-hero card">
			<div><span className="help-eyebrow">AGENT BENCH HELP</span><h1>Build, run, inspect, and measure—without losing the thread.</h1><p>Choose a section for a plain-language map of the app. Start with a project folder, then use chat, commands, or workflows depending on how repeatable the task is.</p></div>
			<div className="help-quick"><button className="btn btn-primary" type="button" onClick={() => onView("work")}>Open Work</button><button className="btn" type="button" onClick={() => onView("workflows")}>Open Workflows</button><button className="btn" type="button" onClick={() => onView("agents")}>Manage agents</button></div>
		</header>
		<nav className="help-index" aria-label="Help sections">{sections.map((section) => <a key={section.id} href={`#${section.id}`}>{section.title}</a>)}</nav>
		<div className="help-grid">{sections.map((section) => <section id={section.id} key={section.id} className="help-section card"><div className="help-section-head"><span className="help-number">{String(sections.indexOf(section) + 1).padStart(2, "0")}</span><div><h2>{section.title}</h2><p>{section.summary}</p></div></div><dl>{section.items.map((item) => <div key={item.label}><dt>{item.label}</dt><dd>{item.text}</dd></div>)}</dl></section>)}</div>
		<footer className="help-footer">Need deeper setup details? See <span className="mono">docs/HOWTO.md</span>, <span className="mono">docs/WORKFLOW-GUIDE.md</span>, and <span className="mono">docs/GUIDE.md</span> in the repository.</footer>
	</div>;
}
