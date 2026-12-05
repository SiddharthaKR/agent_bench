import { useEffect, useMemo, useRef, useState } from "react";
import type { Workflow } from "../../../src/shared/api.ts";
import type { EvalJob, EvalJobRequest, EvalSuiteId } from "../src/dashboard-types.ts";
import { canStartEvalRun, dashboardApi, modesForSuite, scopeJobRequest, suiteLabels, type CatalogPaths } from "./dashboard-api.ts";
import type { RunView } from "../../../web/src/workflows/logic.ts";
import { VerificationCard } from "../../../web/src/fpga/VerificationCard.tsx";
import { EvalPanel } from "./EvalPanel.tsx";
import { ProblemFiles } from "./ProblemFiles.tsx";
import { ResultsScreen } from "./results/ResultsScreen.tsx";
import { WorkflowSelector } from "../../../web/src/workflows/WorkflowSelector.tsx";
import { PerformancePanel, PerformanceResults } from "./PerformancePanel.tsx";
import "./evals.css";

const rtlPromptTemplate = `You are implementing one RTL benchmark task. Work from the specification exactly.

Deliverables:
1. State your short implementation plan and assumptions.
2. Write only the requested synthesizable SystemVerilog module(s), with module/file names from the specification.
3. Write a self-checking testbench if requested.
4. Check widths, signedness, reset behavior, clocking, and parameter edge cases.
5. End with a concise checklist of requirements satisfied and any uncertainty.

Do not invent interfaces, files, dependencies, or test results. If the specification is ambiguous, state the assumption before writing code.`;

const suites: EvalSuiteId[] = ["performance", "verilog-eval", "rtllm", "cvdp", "project"];
const emptyPaths: CatalogPaths = { rtllmRoot: "", cvdpRoot: "", pyrplSource: "", rfsocSource: "" };

export function EvalsScreen({ server, model }: { server: string; model: string }) {
	const [tab, setTab] = useState<EvalSuiteId | "results">("performance");
	const [catalog, setCatalog] = useState<Awaited<ReturnType<typeof dashboardApi.catalog>>>();
	const [paths, setPaths] = useState<CatalogPaths>(emptyPaths);
	const [jobs, setJobs] = useState<EvalJob[]>([]);
	const [allWorkflows, setAllWorkflows] = useState<Workflow[]>([]);
	const [workflowId, setWorkflowId] = useState("");
	const [projectWorkflowId, setProjectWorkflowId] = useState("");
	const [useRoss, setUseRoss] = useState(false);
	const [modes, setModes] = useState<Record<EvalSuiteId, EvalJobRequest["mode"]>>({ performance: "raw", "verilog-eval": "raw", rtllm: "raw", cvdp: "raw", project: "raw" });
	const [catalogLoading, setCatalogLoading] = useState(true);
	const [repeats, setRepeats] = useState(1);
	const [limit, setLimit] = useState(1);
	const [seconds, setSeconds] = useState(120);
	const [task, setTask] = useState("");
	const [dataset, setDataset] = useState("");
	const [error, setError] = useState("");
	const [busy, setBusy] = useState(false);
	const [detail, setDetail] = useState<EvalJob>();
	const catalogRequest = useRef(0);
	const detailId = useRef("");
	const detailRequest = useRef(0);
	const [problemView, setProblemView] = useState<RunView>();
	const [templateCopied, setTemplateCopied] = useState(false);
	async function copyPromptTemplate() {
		try { await navigator.clipboard.writeText(rtlPromptTemplate); setTemplateCopied(true); window.setTimeout(() => setTemplateCopied(false), 1500); }
		catch { setError("Could not copy the template. Select the text below and copy it manually."); }
	}

	const refresh = async () => {
		try {
			const nextJobs = await dashboardApi.list(); setJobs(nextJobs);
			const id = detailId.current;
			if (id) {
				const requestId = ++detailRequest.current;
				const nextDetail = await dashboardApi.get(id);
				if (detailId.current === id && detailRequest.current === requestId) setDetail(nextDetail);
			}
		} catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
	};
	useEffect(() => {
		let active = true;
		const requestId = ++catalogRequest.current;
		void Promise.all([dashboardApi.catalog({ ...paths, cvdpDataset: dataset, cvdpMode: modes.cvdp }), fetch("/api/workflows").then((r) => r.json() as Promise<Workflow[]>), dashboardApi.list()]).then(([nextCatalog, nextWorkflows, nextJobs]) => {
			if (!active) return;
			if (catalogRequest.current === requestId) { setCatalog(nextCatalog); setCatalogLoading(false); }
			const qualityWorkflows = nextWorkflows.filter(item => item.steps.some(step => step.type === "judge"));
			setAllWorkflows(nextWorkflows); setJobs(nextJobs);
			if (!workflowId && qualityWorkflows.length) setWorkflowId((qualityWorkflows.find(item => item.id === "verilog-compare") ?? qualityWorkflows[0]!).id);
		}, (reason: unknown) => { if (active) { if (catalogRequest.current === requestId) setCatalogLoading(false); setError(reason instanceof Error ? reason.message : String(reason)); } });
		return () => { active = false; };
	}, []);
	useEffect(() => {
		const timer = window.setInterval(() => { void refresh(); }, 2500);
		return () => window.clearInterval(timer);
	}, []);
	const activeJobs = useMemo(() => jobs.filter((job) => job.status === "running"), [jobs]);
	const verilogRunning = problemView?.state?.status === "running";
	const suite = catalog?.suites.find((item) => item.id === tab);
	const mode = tab === "verilog-eval" || tab === "results" ? "raw" : modes[tab];
	const hasActiveRun = activeJobs.length > 0 || verilogRunning;
	const canStart = canStartEvalRun(server && model, Boolean(suite?.ready), catalogLoading, busy, hasActiveRun);
	const workflows = useMemo(() => allWorkflows.filter((item) => item.steps.some((step) => step.type === "judge")), [allWorkflows]);
	const projectWorkflows = useMemo<Workflow[]>(
		() => [{ id: "", name: "Built-in (reproduce/fix for RTL debug)", task: "", vars: {}, steps: [], group: "yours" }, ...allWorkflows],
		[allWorkflows],
	);
	const workflow = workflows.find((item) => item.id === workflowId);
	const updatePath = (key: keyof CatalogPaths, value: string) => {
		const next = { ...paths, [key]: value };
		setPaths(next);
		requestCatalog(next, dataset, modes.cvdp);
	};
	const requestCatalog = (nextPaths: CatalogPaths, nextDataset: string, nextCvdpMode: EvalJobRequest["mode"]) => {
		const requestId = ++catalogRequest.current;
		setCatalogLoading(true);
		void dashboardApi.catalog({ ...nextPaths, cvdpDataset: nextDataset, cvdpMode: nextCvdpMode }).then((nextCatalog) => { if (catalogRequest.current === requestId) { setCatalog(nextCatalog); setError(""); } }, (reason: unknown) => { if (catalogRequest.current === requestId) setError(reason instanceof Error ? reason.message : String(reason)); }).finally(() => { if (catalogRequest.current === requestId) setCatalogLoading(false); });
	};
	const updateDataset = (value: string) => { setDataset(value); requestCatalog(paths, value, modes.cvdp); };
	const updateMode = (suiteId: Exclude<EvalSuiteId, "verilog-eval">, value: EvalJobRequest["mode"]) => {
		setModes((old) => ({ ...old, [suiteId]: value }));
		if (suiteId === "cvdp") requestCatalog(paths, dataset, value);
	};
	const refreshPrerequisites = () => requestCatalog(paths, dataset, modes.cvdp);
	async function startPerformance(request: EvalJobRequest) {
		setBusy(true); setError("");
		try { const created = await dashboardApi.start(request); setDetail(created); detailId.current = created.id; await refresh(); }
		finally { setBusy(false); }
	}
	async function start() {
		if (tab === "verilog-eval" || tab === "results" || !canStart || !modesForSuite(tab).includes(mode)) return;
		setBusy(true); setError("");
		try {
			const request: EvalJobRequest = { suite: tab, server, model, mode, repeats: Math.max(1, repeats), limit: Math.max(1, limit), seconds: Math.max(1, seconds) };
			if (tab === "cvdp") { delete request.repeats; delete request.seconds; }
			if (task) request.task = task;
			if (tab === "rtllm" && paths.rtllmRoot) request.root = paths.rtllmRoot;
			if (tab === "cvdp") { if (paths.cvdpRoot) request.root = paths.cvdpRoot; if (dataset) request.dataset = dataset; }
			if (tab === "project") {
				if (paths.pyrplSource) request.pyrplSource = paths.pyrplSource;
				if (paths.rfsocSource) request.rfsocSource = paths.rfsocSource;
				if (mode === "harness" && projectWorkflowId) request.workflow = projectWorkflowId;
				if (mode === "opencode" && useRoss && catalog?.ross?.ready) request.ross = true;
			}
			const created = await dashboardApi.start(scopeJobRequest(request));
			setDetail(created); detailId.current = created.id; await refresh();
		} catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
		finally { setBusy(false); }
	}
	async function openJob(id: string) { try { detailId.current = id; const requestId = ++detailRequest.current; const next = await dashboardApi.get(id); if (detailId.current === id && detailRequest.current === requestId) setDetail(next); } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); } }
	async function stopJob(id: string) { try { await dashboardApi.stop(id); await refresh(); await openJob(id); } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); } }
	function closeDetail() { detailId.current = ""; detailRequest.current++; setDetail(undefined); }

	return <main className="evals-screen">
		<header className="evals-header"><div><h1>Evals</h1><p className="muted">Record one model's quality and serving/hardware performance per evaluation.</p></div></header>
		<nav className="evals-tabs" aria-label="Evaluation suites">
			{[...suites.map((id) => [id, suiteLabels[id]] as const), ["results", "Results"] as const].map(([id, label]) => <button type="button" key={id} className={`btn ${tab === id ? "btn-primary" : "btn-ghost"}`} aria-pressed={tab === id} onClick={() => setTab(id)}>{label}</button>)}
		</nav>
		{error && <p role="alert" className="tone-bad">{error}</p>}
		{tab === "performance" && <><PerformancePanel server={server} model={model} disabled={busy || activeJobs.length > 0 || verilogRunning} start={startPerformance} /><section className="card evals-prompt-template"><div><h2>Prompt template for a fair model run</h2><p className="small muted">Use the same instruction for every task and model run. Replace the benchmark specification after this template; do not add the expected answer.</p></div><button className="btn btn-ghost" type="button" onClick={() => void copyPromptTemplate()}>{templateCopied ? "Copied" : "Copy template"}</button><pre aria-label="RTL benchmark prompt template">{rtlPromptTemplate}</pre></section></>}
		{(!server.trim() || !model.trim()) && <p className="evals-issue" role="status">Select a server with a loaded model before starting an evaluation.</p>}
		<div hidden={tab !== "results"}><ResultsScreen /></div>
		<div hidden={tab !== "verilog-eval"}>
			<section className="card evals-config"><h2>VerilogEval</h2>{catalogLoading && <p className="muted" role="status">Checking setup…</p>}{catalog?.suites.find((item) => item.id === "verilog-eval")?.issues.map((issue) => <p className="evals-issue" key={issue}>{issue}</p>)}<button className="btn btn-ghost" type="button" disabled={catalogLoading} onClick={refreshPrerequisites}>Refresh prerequisites</button><div className="evals-workflow-row"><label>Workflow<WorkflowSelector workflows={workflows} selectedId={workflowId} evalLoaded={true} disabled={busy || activeJobs.length > 0 || verilogRunning || catalogLoading || catalog?.suites.find((item) => item.id === "verilog-eval")?.ready === false} onSelect={setWorkflowId} /></label><button type="button" className="btn btn-ghost small" disabled={!workflowId} onClick={() => window.dispatchEvent(new CustomEvent("agent-bench:open-workflow", { detail: workflowId }))}>Open in Workflows</button></div></section>
			{workflow && <>
				{problemView?.state?.verification?.checks.length ? <VerificationCard verification={problemView.state.verification} /> : null}
				{problemView?.state && <section className="card evals-problem"><h2>Selected problem steps</h2>{problemView.state.steps.map((step) => <article key={`${step.stepId}-${step.round}`}><strong>{workflow.steps.find((item) => item.id === step.stepId)?.name ?? step.stepId}</strong><span className="muted">{step.status}</span><pre>{problemView.lines[step.stepId] || step.text}</pre></article>)}<ProblemFiles runId={problemView.id.slice(0, problemView.id.indexOf("/"))} problem={problemView.id.slice(problemView.id.indexOf("/") + 1)} refreshKey={problemView.state.steps.map((step) => `${step.stepId}:${step.round}:${step.status}`).join(",")} /></section>}
				<EvalPanel workflow={workflow} server={server} model={model} busy={busy || !server.trim() || !model.trim() || activeJobs.length > 0 || catalogLoading || catalog?.suites.find((item) => item.id === "verilog-eval")?.ready === false} show={setProblemView} />
			</>}
		</div>
		{tab !== "results" && tab !== "verilog-eval" && tab !== "performance" && <>
			<section className="card evals-config">
				<h2>{suiteLabels[tab]}</h2>{suite?.description ? <p>{suite.description}</p> : <p className="muted" role="status">{catalogLoading ? "Checking setup…" : "Could not load suite setup details."}</p>}
				{catalogLoading && <p className="muted" role="status">Checking setup…</p>}{suite?.issues.map((issue) => <p className="evals-issue" key={issue}>{issue}</p>)}
				<button className="btn btn-ghost" type="button" disabled={catalogLoading} onClick={refreshPrerequisites}>Refresh prerequisites</button>
				{tab === "rtllm" && <PathField label="RTLLM benchmark root" value={paths.rtllmRoot} onChange={(value) => updatePath("rtllmRoot", value)} />}
				{tab === "cvdp" && <><PathField label="CVDP benchmark root" value={paths.cvdpRoot} onChange={(value) => updatePath("cvdpRoot", value)} /><PathField label="Dataset path (optional)" value={dataset} onChange={updateDataset} /><p className="small muted">CVDP runs one batch with the runner timeout. Task limit controls the batch size; repeats and custom seconds are not available.</p></>}
					{tab === "project" && <><PathField label="PyRPL source folder" value={paths.pyrplSource} onChange={(value) => updatePath("pyrplSource", value)} /><PathField label="Private target RFSoC source folder" value={paths.rfsocSource} onChange={(value) => updatePath("rfsocSource", value)} />
					<label>Task<select className="input" value={task} onChange={(event) => setTask(event.target.value)}><option value="">All available tasks</option>{suite?.tasks.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label></>}
				<div className="evals-fields"><label>Mode<select className="input" value={mode} onChange={(event) => updateMode(tab, event.target.value as EvalJobRequest["mode"])}>{modesForSuite(tab).map((value) => <option key={value}>{value}</option>)}</select></label>
					{tab !== "cvdp" && <label>Repeats<input className="input" type="number" min={1} max={10} value={repeats} onChange={(event) => setRepeats(Number(event.target.value))} /></label>}
					<label>Task limit<input className="input" type="number" min={1} max={25} value={limit} onChange={(event) => setLimit(Number(event.target.value))} /></label>
					{tab !== "cvdp" && <label>Seconds per task<input className="input" type="number" min={1} max={3600} value={seconds} onChange={(event) => setSeconds(Number(event.target.value))} /></label>}
				</div>
				{tab === "project" && mode === "harness" && <>
					<label>Workflow<WorkflowSelector workflows={projectWorkflows} selectedId={projectWorkflowId} evalLoaded={true} disabled={busy || activeJobs.length > 0 || catalogLoading} onSelect={setProjectWorkflowId} /></label>
					<p className="small muted">To test Ross here, pick a workflow whose agent has Ross attached (Agents screen).</p>
				</>}
				{tab === "project" && mode === "opencode" && (
					catalog?.ross?.ready
						? <label className="check"><input type="checkbox" checked={useRoss} onChange={(event) => setUseRoss(event.target.checked)} />Use AMD Ross</label>
						: catalog?.ross ? <p className="small muted">{catalog.ross.issue || "AMD Ross setup is incomplete."}</p> : null
				)}
				<button type="button" className="btn btn-primary" disabled={!canStart} onClick={() => void start()}>{busy ? "Starting…" : catalogLoading ? "Checking setup…" : !server.trim() ? "Select a server" : hasActiveRun ? "A run is active" : "Run bounded check"}</button>
			</section>
		</>}
		{tab === "verilog-eval" && <section className="card evals-jobs"><h2>Past VerilogEval runs</h2><p className="muted">They are saved under Results, where you can open, rerun or delete each one.</p><button type="button" className="btn btn-ghost" onClick={() => setTab("results")}>Open Results</button></section>}
		{tab !== "verilog-eval" && <section className="card evals-jobs"><h2>Run history</h2>{jobs.length === 0 ? <p className="muted">No managed runs yet.</p> : <div className="evals-job-list">{jobs.map((job) => <button className="btn btn-ghost evals-job" type="button" key={job.id} onClick={() => void openJob(job.id)}><span>{suiteLabels[job.request.suite]}</span><span>{job.request.mode}</span><span>{job.status}</span><time>{new Date(job.startedAt).toLocaleString()}</time></button>)}</div>}</section>}
		{detail && <section className="card evals-detail"><div className="evals-detail-head"><h2>Run details · {detail.status}</h2>{detail.status === "running" && <button className="btn btn-danger" type="button" onClick={() => void stopJob(detail.id)}>Stop</button>}<button className="btn btn-ghost" type="button" onClick={closeDetail}>Close</button></div><PerformanceResults job={detail} /><p className="small muted">{detail.id} · {detail.artifactFolder}</p><pre aria-label="Run output">{detail.output || "Waiting for output…"}</pre></section>}
		{activeJobs.length > 0 && <p className="small muted" role="status">{activeJobs.length} managed run{activeJobs.length === 1 ? "" : "s"} active. This view keeps polling while hidden.</p>}
	</main>;
}

function PathField({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
	return <label>{label}<input className="input" value={value} onChange={(event) => onChange(event.target.value)} /></label>;
}
