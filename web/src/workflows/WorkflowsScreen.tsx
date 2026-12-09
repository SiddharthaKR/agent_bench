import { QuestionCard } from "../QuestionCard.tsx";
import { useEffect, useRef, useState } from "react";
import type { ScreenProps } from "../App.tsx";
import type { AgentDetail } from "../../../src/shared/agents.ts";
import type { Workflow, WorkflowEvent, WorkflowPlanMessage, WorkflowStarter, WorkflowStep } from "../../../src/shared/api.ts";
import { api, listen, runEventsUrl } from "../api.ts";
import { applyRunEvent, canResumePastRun, countRuns, nextId, removeStep, runStatus } from "./logic.ts";
import type { RunView } from "./logic.ts";
import { runsApi, type SavedRunDetail, type SavedRunSummary } from "./runs-api.ts";
import { StepCard } from "./StepCard.tsx";
import { getEvalPlugin } from "../eval-plugin.ts";
import { TutorialTour } from "./TutorialTour.tsx";
import { freeTutorialFolder, TUTORIAL_FILES, TUTORIAL_WORKFLOW_ID, tutorialWorkflow, type TutorialStep } from "./tutorial.ts";
import { showsEvalPanel } from "../eval-panel.ts";
import { WorkflowGraph } from "./WorkflowGraph.tsx";
import { WorkflowCanvas } from "./WorkflowCanvas.tsx";
import { connectWorkflowSteps, preflightWorkflowGraph } from "./graph-connections.ts";
import { GraphAttemptPanel } from "./GraphAttemptPanel.tsx";
import { applyGraphEvidence, graphEvidenceFromSaved, graphEvidenceFromSnapshot, type GraphEvidence } from "./graph-evidence.ts";
import { VerificationCard } from "../fpga/VerificationCard.tsx";
import { FactoryObservations, FactoryRunPanel } from "./FactoryRunPanel.tsx";
import { WorkflowSelector } from "./WorkflowSelector.tsx";
import { WorkflowUses } from "./WorkflowUses.tsx";
import { lastWorkflow, pickInitialWorkflow } from "./selector.ts";
import { addProjectCommand, fetchProjectCommands } from "../work/project-commands.ts";
import {
	DraftBanner,
	DraftPromptHelper,
	OPEN_WORKFLOW_DRAFT_EVENT,
	PLAN_MESSAGE_LIMIT,
	acceptDraftCommand,
	createDraftState,
	discardDraftState,
	draftWorkflowApi,
	planWorkflowApi,
	recentPlanningMessages,
	removeDraftCommand,
	reviewedDraftGoal,
	saveDraftWorkflow,
	WorkflowPlanThread,
	type DraftState,
} from "./draft.tsx";
import type { DraftWorkflowSuccess } from "../../../src/shared/api.ts";
import "./workflows.css";

function sentence(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

export function WorkflowsScreen(props: ScreenProps) {
	const evalPlugin = getEvalPlugin();
	const [workflows, setWorkflows] = useState<Workflow[]>([]);
	const [starters, setStarters] = useState<WorkflowStarter[]>([]);
	const drafts = useRef<Workflow[]>([]);
	const [selected, setSelected] = useState("");
	const [saved, setSaved] = useState<Record<string, string>>({});
	const [errors, setErrors] = useState<Record<string, string>>({});
	const [saveErrors, setSaveErrors] = useState<Record<string, string>>({});
	const [loading, setLoading] = useState(true);
	const [busy, setBusy] = useState(false);
	const [runs, setRuns] = useState<Record<string, RunView>>({});
	const [open, setOpen] = useState<Record<string, boolean>>({});
	const [variableRows, setVariableRows] = useState<Record<string, [string, string][]>>({});
	const [startFrom, setStartFrom] = useState<Record<string, string>>({});
	const [stopAfter, setStopAfter] = useState<Record<string, string>>({});
	const [pastRuns, setPastRuns] = useState<SavedRunSummary[]>([]);
	const [openedPastRun, setOpenedPastRun] = useState<SavedRunDetail | undefined>();
	const [pastRunsOpen, setPastRunsOpen] = useState(false);
	const [varsOpen, setVarsOpen] = useState(false);
	const [protectOpen, setProtectOpen] = useState(false);
	const [workflowView, setWorkflowView] = useState<"graph" | "steps">("steps");
	const [connectionMode, setConnectionMode] = useState<"sequence" | "parallel">("sequence");
	const [graphSelection, setGraphSelection] = useState<{ workflowId: string; stepId: string }>();
	const [graphEvidence, setGraphEvidence] = useState<{ runId: string; value: GraphEvidence }>();
	const [pastGraphStep, setPastGraphStep] = useState<string>();
	const [graphFeedback, setGraphFeedback] = useState<{ id: string; text: string; error?: boolean }>();
	const [preflight, setPreflight] = useState<{ workflow: Workflow; folder: string; server: string; result: ReturnType<typeof preflightWorkflowGraph> }>();
	const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
	const saves = useRef(new Map<string, Promise<void>>());
	const deleting = useRef(new Set<string>());
	const closeStream = useRef<(() => void) | undefined>(undefined);
	const active = useRef<{ workflowId: string; id: string } | undefined>(undefined);
	const cards = useRef(new Map<string, HTMLElement>());
	const mounted = useRef(true);
	const screenRef = useRef<HTMLDivElement>(null);
	const [draftOpen, setDraftOpen] = useState(false);
	const [draftGoal, setDraftGoal] = useState("");
	const [drafting, setDrafting] = useState(false);
	const [planning, setPlanning] = useState(false);
	const [planMessages, setPlanMessages] = useState<WorkflowPlanMessage[]>([]);
	const [planError, setPlanError] = useState("");
	const [planReference, setPlanReference] = useState<Workflow>();
	const [draftFail, setDraftFail] = useState<{ errors: string[]; raw: string } | undefined>();
	const [draftNotice, setDraftNotice] = useState("");
	const [openNotice, setOpenNotice] = useState("");
	const [agentDetails, setAgentDetails] = useState<AgentDetail[]>([]);
	const [agentsError, setAgentsError] = useState(false);
	const noticeShown = useRef(false);
	const draftAbort = useRef<AbortController | undefined>(undefined);
	const [activeDraft, setActiveDraft] = useState<DraftState | undefined>();
	const [previousDraft, setPreviousDraft] = useState<DraftState>();
	const latestDraft = useRef(activeDraft);
	latestDraft.current = activeDraft;
	const loadingRef = useRef(loading);
	loadingRef.current = loading;
	const busyRef = useRef(busy);
	busyRef.current = busy;
	const folderRef = useRef(props.folder);
	folderRef.current = props.folder;
	const pendingOpenWorkflow = useRef("");
	const priorSelected = useRef("");
	const isDraft = !!activeDraft;
	const workflow = activeDraft ? activeDraft.workflow : workflows.find((item) => item.id === selected);
	const designBusy = planning || drafting;
	const activeId = workflow?.id ?? selected;
	const run = runs[selected];
	const state = run?.state;
	const status = runStatus(state, run?.workflow.steps ?? workflow?.steps ?? []);
	const report = (id: string, error: unknown) => {
		if (mounted.current) setErrors((previous) => ({ ...previous, [id]: sentence(error) }));
	};
	const clearError = (id: string) => setErrors((previous) => ({ ...previous, [id]: "" }));
	const replaceWorkflows = (next: Workflow[]) => {
		drafts.current = next;
		setWorkflows(next);
	};
	const selectWorkflow = (id: string) => {
		setSelected(id);
		setOpenNotice("");
		if (id) lastWorkflow(folderRef.current, id);
	};

	function save(item: Workflow): Promise<void> {
		const previous = saves.current.get(item.id) ?? Promise.resolve();
		const pending = previous.catch(() => {}).then(async () => {
			await api.saveWorkflow(item);
			if (mounted.current) {
				setSaved((old) => ({ ...old, [item.id]: JSON.stringify(item) }));
				setSaveErrors((old) => ({ ...old, [item.id]: "" }));
			}
		});
		saves.current.set(item.id, pending);
		return pending;
	}

	function scheduleSave(next: Workflow) {
		clearTimeout(timers.current.get(next.id));
		timers.current.set(next.id, setTimeout(() => {
			timers.current.delete(next.id);
			void save(next).catch((error: unknown) => {
				if (mounted.current) setSaveErrors((old) => ({ ...old, [next.id]: sentence(error) }));
			});
		}, 800));
	}

	function edit(next: Workflow) {
		if (activeDraft && next.id === activeDraft.workflow.id) {
			setActiveDraft({ ...activeDraft, workflow: next });
			return;
		}
		if (deleting.current.has(next.id)) return;
		replaceWorkflows(drafts.current.map((item) => item.id === next.id ? next : item));
		scheduleSave(next);
	}

	function openDraftResult(result: DraftWorkflowSuccess) {
		if (!latestDraft.current) priorSelected.current = selected;
		setPreviousDraft(latestDraft.current);
		const nextDraft = createDraftState(result.workflow, result.newCommands, result.server, result.notice, drafts.current.map((item) => item.id));
		setActiveDraft(nextDraft);
		setVariableRows((rows) => ({ ...rows, [nextDraft.workflow.id]: Object.entries(nextDraft.workflow.vars) }));
		setDraftOpen(false);
		setPlanReference(undefined);
		setDraftFail(undefined);
		if (result.notice && !noticeShown.current) {
			noticeShown.current = true;
			setDraftNotice(result.notice);
		}
	}

	function discardDraft() {
		if (!activeDraft) return;
		setActiveDraft(discardDraftState(activeDraft));
		setPreviousDraft(undefined);
		if (priorSelected.current) setSelected(priorSelected.current);
	}

	function draftContext(reference = planReference ?? activeDraft?.workflow) {
		return reference ? JSON.stringify(reference).slice(0, 6000) : undefined;
	}

	async function askPlanner() {
		const question = draftGoal.trim();
		if (!question || draftAbort.current) return;
		const controller = new AbortController();
		draftAbort.current = controller;
		setPlanning(true);
		setPlanError("");
		const pending: WorkflowPlanMessage[] = [...planMessages, { role: "user", content: question }];
		try {
			const messages = recentPlanningMessages(pending);
			const result = await planWorkflowApi({ messages, context: draftContext(), folder: props.folder, server: props.server, model: props.model }, controller.signal);
			if (controller.signal.aborted || !mounted.current) return;
			setPlanMessages([...pending, { role: "assistant", content: result.reply }]);
			setDraftGoal("");
		} catch (error) {
			if (!controller.signal.aborted && mounted.current) setPlanError(sentence(error));
		} finally {
			if (mounted.current) setPlanning(false);
			if (draftAbort.current === controller) draftAbort.current = undefined;
		}
	}

	async function runDraft() {
		if ((!planMessages.length && !draftGoal.trim()) || draftAbort.current) return;
		const goal = reviewedDraftGoal(recentPlanningMessages(planMessages), draftGoal, draftContext());
		const controller = new AbortController();
		draftAbort.current = controller;
		setDrafting(true);
		setDraftFail(undefined);
		clearError("");
		try {
			const res = await draftWorkflowApi({ goal, folder: props.folder, server: props.server, model: props.model }, controller.signal);
			if (!mounted.current || controller.signal.aborted || draftAbort.current !== controller) return;
			if (res.notice && !noticeShown.current) {
				noticeShown.current = true;
				setDraftNotice(res.notice);
			}
			if (res.ok) {
				openDraftResult(res);
			} else {
				setDraftFail({ errors: res.errors, raw: res.raw });
			}
		} catch (error) {
			if (!controller.signal.aborted && mounted.current) report("", error);
		} finally {
			if (mounted.current) setDrafting(false);
			if (draftAbort.current === controller) draftAbort.current = undefined;
		}
	}

	function requestInterfaceFix(focus: string) {
		if (!workflow || draftAbort.current) return;
		const goal = `Diagnose the workflow interfaces and propose the smallest fix. Keep existing steps and variables. Issue: ${focus}`;
		setPlanReference(workflow);
		setDraftGoal(goal);
		setDraftOpen(true);
	}

	function saveDraft() {
		if (!activeDraft) return;
		const draftToSave = activeDraft;
		void action("", async () => {
			await saveDraftWorkflow(draftToSave, {
				saveWorkflow: save,
				addCommand: (cmd) => addProjectCommand(props.folder, cmd),
			});
			if (!mounted.current) return;
			const savedWf = draftToSave.workflow;
			const rest = drafts.current.filter((item) => item.id !== savedWf.id);
			replaceWorkflows([...rest, savedWf]);
			setActiveDraft(undefined);
			setPreviousDraft(undefined);
			selectWorkflow(savedWf.id);
		});
	}

	const refreshPastRuns = () => {
		void runsApi.list().then((items) => { if (mounted.current) setPastRuns(items); }, () => {});
	};

	useEffect(() => {
		mounted.current = true;
		let cancelled = false;
		refreshPastRuns();
		void Promise.all([api.workflows(), api.workflowStarters()]).then(([items, availableStarters]) => {
			if (cancelled) return;
			setStarters(availableStarters);
			replaceWorkflows(items);
			setSaved(Object.fromEntries(items.map((item) => [item.id, JSON.stringify(item)])));
			setVariableRows(Object.fromEntries(items.map((item) => [item.id, Object.entries(item.vars)])));
			loadingRef.current = false;
			const pendingId = pendingOpenWorkflow.current;
			pendingOpenWorkflow.current = "";
			if (pendingId && (busyRef.current || latestDraft.current)) {
				setOpenNotice("The workflow was not opened because the current one has unsaved changes or is running.");
				setSelected(pickInitialWorkflow(items, lastWorkflow(folderRef.current)));
			} else if (pendingId && items.some((item) => item.id === pendingId)) {
				selectWorkflow(pendingId);
				setWorkflowView("graph");
			} else {
				setSelected(pickInitialWorkflow(items, lastWorkflow(folderRef.current)));
			}
		}, (error: unknown) => { if (!cancelled) report("", error); }).finally(() => {
			if (!cancelled) {
				loadingRef.current = false;
				setLoading(false);
			}
		});
		return () => {
			cancelled = true;
			mounted.current = false;
			draftAbort.current?.abort();
			closeStream.current?.();
			for (const timer of timers.current.values()) clearTimeout(timer);
		};
	}, []);

	useEffect(() => {
		const onOpenDraft = (event: Event) => {
			const detail = (event as CustomEvent<DraftWorkflowSuccess>).detail;
			if (detail?.ok) openDraftResult(detail);
		};
		window.addEventListener(OPEN_WORKFLOW_DRAFT_EVENT, onOpenDraft);
		return () => window.removeEventListener(OPEN_WORKFLOW_DRAFT_EVENT, onOpenDraft);
	});

	useEffect(() => {
		const onOpenWorkflow = (event: Event) => {
			const id = (event as CustomEvent<unknown>).detail;
			if (typeof id !== "string" || !id) return;
			if (busyRef.current || latestDraft.current) {
				setOpenNotice("The workflow was not opened because the current one has unsaved changes or is running.");
				return;
			}
			if (loadingRef.current) {
				pendingOpenWorkflow.current = id;
				return;
			}
			if (drafts.current.some((item) => item.id === id)) {
				selectWorkflow(id);
				setWorkflowView("graph");
			}
		};
		window.addEventListener("agent-bench:open-workflow", onOpenWorkflow);
		return () => window.removeEventListener("agent-bench:open-workflow", onOpenWorkflow);
	}, []);

	useEffect(() => {
		let cancelled = false;
		setAgentsError(false);
		void api.agents(props.folder).then(
			(items) => {
				if (!cancelled) {
					setAgentDetails(items);
					setAgentsError(false);
				}
			},
			() => {
				if (!cancelled) {
					setAgentDetails([]);
					setAgentsError(true);
				}
			},
		);
		return () => { cancelled = true; };
	}, [props.folder]);

	useEffect(() => {
		const parent = screenRef.current?.parentElement;
		if (!parent || typeof MutationObserver === "undefined") return;
		const observer = new MutationObserver(() => {
			if (parent.hasAttribute("hidden")) {
				setActiveDraft((current) => (current ? discardDraftState(current) : current));
			}
		});
		observer.observe(parent, { attributes: true, attributeFilter: ["hidden"] });
		return () => observer.disconnect();
	}, []);

	useEffect(() => {
		if (drafts.current.length === 0) return;
		setSelected(pickInitialWorkflow(drafts.current, lastWorkflow(props.folder)));
	}, [props.folder]);

	async function action(id: string, operation: () => Promise<unknown>) {
		setBusy(true);
		clearError(id);
		try { await operation(); } catch (error) { report(id, error); }
		finally { if (mounted.current) setBusy(false); }
	}

	function createWorkflow() {
		void action("", async () => {
			const item: Workflow = { id: nextId("workflow", drafts.current.map((item) => item.id)), name: "New workflow", task: "", vars: {}, steps: [] };
			await save(item);
			replaceWorkflows([...drafts.current, item]);
			selectWorkflow(item.id);
			setVariableRows((rows) => ({ ...rows, [item.id]: [] }));
		});
	}

	function addStarter(id: string) {
		void action("", async () => {
			const item = await api.addWorkflowStarter(id);
			const remaining = drafts.current.filter((workflow) => workflow.id !== item.id);
			replaceWorkflows([...remaining, item].sort((a, b) => a.name.localeCompare(b.name)));
			setSaved((old) => ({ ...old, [item.id]: JSON.stringify(item) }));
			setVariableRows((rows) => ({ ...rows, [item.id]: Object.entries(item.vars) }));
			selectWorkflow(item.id);
		});
	}

	// ---------- Workflow tutorial (beginner tour; hidden when AGENT_BENCH_GUIDES=off) ----------
	const [tutorialOpen, setTutorialOpen] = useState(false);
	const tutorialId = useRef("");
	async function performTutorial(step: TutorialStep) {
		if (step.action === "make-project") {
			// A fresh folder inside the current project; existing files are never overwritten.
			const top = new Set((await api.tree(props.folder)).map((node) => node.name));
			const name = freeTutorialFolder((candidate) => top.has(candidate));
			for (const [file, text] of Object.entries(TUTORIAL_FILES)) await api.writeFile(props.folder, `${name}/${file}`, text);
			const sep = props.folder.includes("\\") ? "\\" : "/";
			props.setFolder(`${props.folder.replace(/[\\/]+$/, "")}${sep}${name}`);
		} else if (step.action === "create-workflow") {
			const ids = drafts.current.map((item) => item.id);
			let id = TUTORIAL_WORKFLOW_ID;
			for (let n = 2; ids.includes(id); n++) id = `${TUTORIAL_WORKFLOW_ID}-${n}`;
			const item: Workflow = { ...tutorialWorkflow(), id, task: "", vars: {}, steps: [], protect: [] };
			await save(item);
			replaceWorkflows([...drafts.current, item]);
			setVariableRows((rows) => ({ ...rows, [id]: [] }));
			selectWorkflow(id);
			tutorialId.current = id;
		} else if (step.action === "fill" && step.fill) {
			const current = drafts.current.find((item) => item.id === tutorialId.current);
			if (!current) throw new Error("The tutorial workflow is gone. Close the tutorial and start it again.");
			const next = step.fill(current);
			edit(next);
			setVariableRows((rows) => ({ ...rows, [next.id]: Object.entries(next.vars) }));
			if (step.target?.startsWith("step:")) {
				const stepId = step.target.slice("step:".length);
				setOpen((previous) => ({ ...previous, [`${next.id}/${stepId}`]: true }));
			}
			selectWorkflow(next.id);
		} else if (step.action === "focus-run") {
			const run = document.querySelector<HTMLButtonElement>(".wf-actions .btn");
			run?.scrollIntoView({ block: "center" });
			run?.focus();
		}
	}

	function deleteWorkflow() {
		if (!workflow || !window.confirm("Delete this workflow?")) return;
		const id = workflow.id;
		deleting.current.add(id);
		clearTimeout(timers.current.get(id));
		timers.current.delete(id);
		void action(id, async () => {
			try {
				await saves.current.get(id)?.catch(() => {});
				await api.deleteWorkflow(id);
				const remaining = drafts.current.filter((item) => item.id !== id);
				replaceWorkflows(remaining);
				setSelected((current) => {
					const nextId = current === id ? remaining[0]?.id ?? "" : current;
					if (nextId) lastWorkflow(props.folder, nextId);
					return nextId;
				});
				setRuns((previous) => { const next = { ...previous }; delete next[id]; return next; });
			} catch (error) {
				const draft = drafts.current.find((item) => item.id === id);
				if (draft && mounted.current) scheduleSave(draft);
				throw error;
			} finally { deleting.current.delete(id); }
		});
	}

	function connect(initial: RunView) {
		if (!mounted.current) return;
		closeStream.current?.();
		active.current = { workflowId: initial.workflow.id, id: initial.id };
		setRuns((previous) => ({ ...previous, [initial.workflow.id]: initial }));
		closeStream.current = listen<WorkflowEvent>(runEventsUrl(initial.id), (event) => {
			if (!mounted.current || active.current?.id !== initial.id) return;
			setGraphEvidence((previous) => ({
				runId: initial.id,
				value: applyGraphEvidence(previous?.runId === initial.id ? previous.value : undefined, event),
			}));
			// Work stays mounted behind this screen. Tell its file tree when a workflow may
			// have created an artifact such as a VCD, instead of leaving it stale.
			if (event.type === "state") window.dispatchEvent(new CustomEvent("agent-bench:workflow-files-changed", { detail: initial.folder }));
			setRuns((previous) => {
				const prior = previous[initial.workflow.id];
				if (!prior || prior.id !== initial.id) return previous;
				return { ...previous, [initial.workflow.id]: applyRunEvent(prior, event) };
			});
		}, () => {
			if (mounted.current && active.current?.id === initial.id) setGraphEvidence(undefined);
		});
	}

	async function stopOtherRun(exceptId?: string) {
		const old = active.current;
		if (!old || old.id === exceptId) return;
		const oldRun = runs[old.workflowId];
		if (!oldRun?.state || oldRun.state.status === "running" || oldRun.state.status === "waiting" || oldRun.state.status === "paused") {
			await api.stopRun(old.id);
			if (!mounted.current) return;
			setRuns((previous) => {
				const prior = previous[old.workflowId];
				return prior ? { ...previous, [old.workflowId]: { ...prior, state: { round: 1, current: null, steps: [], log: [], ...prior.state, status: "stopped" } } } : previous;
			});
		}
	}

	function start() {
		if (!workflow || (!props.model && workflow.steps.some((step) => step.type === "agent" || step.type === "raw" || step.type === "judge"))) return;
		const currentWorkflow = workflow;
		const chosenFrom = startFrom[currentWorkflow.id];
		const chosenTo = stopAfter[currentWorkflow.id];
		const fromStep = chosenFrom && currentWorkflow.steps.some((s) => s.id === chosenFrom) && chosenFrom !== currentWorkflow.steps[0]?.id ? chosenFrom : undefined;
		const toStep = chosenTo && currentWorkflow.steps.some((s) => s.id === chosenTo) && chosenTo !== currentWorkflow.steps.at(-1)?.id ? chosenTo : undefined;
		void action(workflow.id, async () => {
			await stopOtherRun();
			if (!mounted.current) return;
			const { id } = await api.startRun({
				workflow: currentWorkflow,
				folder: props.folder,
				server: props.server,
				model: props.model,
				task: currentWorkflow.task,
				ipPins: props.settings.ipPins,
				compileAfterEdit: props.settings.compileAfterEdit,
				vivadoLogDigest: props.settings.vivadoLogDigest,
				errorLibraryHints: props.settings.errorLibraryHints,
				collectErrorCandidates: props.settings.collectErrorCandidates,
				askRemote: props.settings.askRemote,
				escalate: props.settings.escalate,
				...(fromStep ? { fromStep } : {}),
				...(toStep ? { toStep } : {}),
			});
			setOpenedPastRun(undefined);
			const initial: RunView = { id, workflow: currentWorkflow, folder: props.folder, lines: {} };
			connect(initial);
			refreshPastRuns();
		});
	}

	async function openPastRun(id: string) {
		await action("", async () => {
			const detail = await runsApi.get(id);
			if (mounted.current) {
				setOpenedPastRun(detail);
				setPastGraphStep(undefined);
				setPastRunsOpen(false);
			}
		});
	}

	async function deletePastRun(id: string) {
		await action("", async () => {
			await runsApi.remove(id);
			if (!mounted.current) return;
			if (openedPastRun?.id === id) setOpenedPastRun(undefined);
			refreshPastRuns();
		});
	}

	function resumePastRun(detail: SavedRunDetail, stepId?: string) {
		void action(detail.workflow.id, async () => {
			await stopOtherRun(detail.id);
			if (!mounted.current) return;
			await api.resumeRun(detail.id, stepId);
			setOpenedPastRun(undefined);
			selectWorkflow(detail.workflow.id);
			connect({ id: detail.id, workflow: detail.workflow, folder: detail.folder, lines: {} });
			refreshPastRuns();
		});
	}

	function resume(stepId?: string) {
		if (!run || !workflow) return;
		void action(workflow.id, async () => {
			await stopOtherRun(run.id);
			if (!mounted.current) return;
			await api.resumeRun(run.id, stepId);
			if (active.current?.id !== run.id) connect({ id: run.id, workflow: run.workflow, folder: run.folder, lines: {} });
		});
	}
	function stop() {
		if (run && workflow) void action(workflow.id, () => api.stopRun(run.id));
	}
	function showStep(id: string) {
		setOpen((previous) => ({ ...previous, [`${selected}/${id}`]: true }));
		requestAnimationFrame(() => cards.current.get(id)?.scrollIntoView({ behavior: "smooth", block: "nearest" }));
	}

	function inspectGraphStep(id: string) {
		if (!workflow) return;
		setGraphSelection({ workflowId: workflow.id, stepId: id });
		setOpen((previous) => ({ ...previous, [`${selected}/${id}`]: true }));
	}
	function addStep(type: "agent" | "command" | "research") {
		if (!workflow || busy || running || paused) return;
		const id = nextId("step", workflow.steps.map((step) => step.id));
		const step: WorkflowStep = type === "command"
			? { id, name: "New command", type, command: [] }
			: type === "research"
				? { id, name: "New research", type, query: "", tools: ["read_file", "repo_map"] }
				: { id, name: "New step", type, agent: props.agent || props.config.agents[0]?.id || "", task: "" };
		edit({ ...workflow, steps: [...workflow.steps, step] });
		setOpen((previous) => ({ ...previous, [`${selected}/${id}`]: true }));
	}

	function connectSteps(from: string, to: string) {
		if (!workflow || busy || running || paused) return;
		const result = connectWorkflowSteps(workflow, from, to, connectionMode, props.server || undefined);
		if (!result.ok) {
			setGraphFeedback({ id: workflow.id, text: result.error, error: true });
			return;
		}
		if (result.workflow !== workflow) edit(result.workflow);
		setGraphFeedback({ id: workflow.id, text: connectionMode === "parallel" ? "Parallel group set." : "Execution order set." });
	}

	function checkSetup() {
		if (!workflow) return;
		const current = workflow;
		const folder = props.folder;
		const server = props.server;
		void action(current.id, async () => {
			const project = await fetchProjectCommands(folder);
			if (!mounted.current) return;
			const result = preflightWorkflowGraph(current, {
				serverIds: props.config.servers.map((item) => item.id),
				defaultServer: server || undefined,
				agentIds: props.config.agents.map((item) => item.id),
				projectCommandNames: project.error ? undefined : project.commands.map((item) => item.name),
			});
			if (project.error) result.issues.push({ severity: "warning", message: project.error });
			setPreflight({ workflow: current, folder, server, result });
		});
	}
	function updateVariables(rows: [string, string][]) {
		if (!workflow) return;
		setVariableRows((previous) => ({ ...previous, [workflow.id]: rows }));
		edit({ ...workflow, vars: Object.fromEntries(rows.filter(([name]) => name !== "")) });
	}

	const counts = countRuns(run?.workflow.steps ?? [], state?.steps ?? []);
	// A VerilogEval problem shown in the cards is driven by the panel below, not by these buttons.
	const evalView = run?.id.includes("/") ?? false;
	const canResume = !evalView && state && ["failed", "stopped", "paused"].includes(state.status);
	const running = !!run && (!state || state.status === "running" || state.status === "waiting");
	const paused = state?.status === "paused";
	const canEditGraph = !busy && !running && !paused && !evalView;
	const graphStep = graphSelection?.workflowId === workflow?.id ? workflow?.steps.find((step) => step.id === graphSelection?.stepId) : undefined;
	const currentPreflight = preflight?.workflow === workflow && preflight?.folder === props.folder && preflight?.server === props.server ? preflight.result : undefined;
	const mainText = running ? "Stop" : paused ? "Continue" : state && state.status !== "idle" ? "Run again" : "Run workflow";
	const workflowNeedsModel = Boolean(workflow?.steps.some((step) => step.type === "agent" || step.type === "raw" || step.type === "judge"));
	const rows = variableRows[activeId] ?? [];
	const selectedFrom = workflow && startFrom[workflow.id] && workflow.steps.some((s) => s.id === startFrom[workflow.id]) ? startFrom[workflow.id]! : (workflow?.steps[0]?.id ?? "");
	const selectedTo = workflow && stopAfter[workflow.id] && workflow.steps.some((s) => s.id === stopAfter[workflow.id]) ? stopAfter[workflow.id]! : (workflow?.steps.at(-1)?.id ?? "");

	return <div ref={screenRef} className="wf-screen">
		{tutorialOpen && props.config.guides !== false && props.settings.guides && <TutorialTour perform={performTutorial} onClose={() => setTutorialOpen(false)} rootRef={screenRef} />}
		<header className="wf-row"><h1>Workflows</h1>{props.config.guides !== false && props.settings.guides && <button type="button" className="btn btn-primary small" disabled={tutorialOpen} onClick={() => setTutorialOpen(true)}>Workflow tutorial</button>}<span className={`pill ${status.tone}`} role="status">{status.text}</span><span className="muted">Plain code runs the steps in order. The model is used only inside agent steps.</span></header>
		{state?.verification && <VerificationCard verification={state.verification} />}
		{state?.factory && <FactoryRunPanel factory={state.factory} verified={state.status === "done" && !!state.verifiedCandidate} />}
		{state?.verifiedCandidate && state.verification?.overall !== "pass" && <div className="wf-row"><span className="pill ok">Verified prior candidate: Round {state.verifiedCandidate.round} ({state.verifiedCandidate.checkStepIds.join(", ")})</span></div>}
		<section className="card wf-workflow">
			<div className="wf-row wf-between"><div className="wf-row wf-choices"><span className="label">Workflow</span><div data-tutorial-target="workflow-selector"><WorkflowSelector workflows={workflows} starters={starters} selectedId={selected} evalLoaded={!!evalPlugin} disabled={loading || busy || isDraft} onSelect={selectWorkflow} onAddStarter={addStarter} /></div><button type="button" className="btn btn-dashed small" disabled={loading || busy || isDraft} onClick={createWorkflow}>+ New workflow</button><button type="button" className="btn btn-dashed small" disabled={loading || busy || designBusy} aria-expanded={draftOpen} onClick={() => setDraftOpen((v) => !v)}>Plan with AI</button></div>{workflow && <span className={`pill ${!isDraft && saved[selected] === JSON.stringify(workflow) ? "" : "warn"}`}>{isDraft ? "Draft — not saved" : saved[selected] === JSON.stringify(workflow) ? "Saved" : "Unsaved"}</span>}</div>
			{workflow?.factory && <label className="wf-row">Factory mode
				<select className="input" value={workflow.factory.mode ?? "checkpointed"} disabled={!canEditGraph} onChange={event => {
					if (!workflow.factory) return;
					edit({ ...workflow, factory: { ...workflow.factory, mode: event.target.value === "yolo" ? "yolo" : "checkpointed" } });
				}}><option value="checkpointed">Checkpointed</option><option value="yolo">Unattended</option></select>
			</label>}
			{draftNotice && <div role="status" className="small muted">{draftNotice}</div>}
			{openNotice && <div role="status" className="small tone-bad">{openNotice}</div>}
			{draftOpen && (
				<div className="wf-draft-box">
					<WorkflowPlanThread messages={planMessages} />
					{planMessages.length === 0 && <DraftPromptHelper
						folder={props.folder}
						agents={props.config.agents.map((a) => a.id)}
						disabled={designBusy}
						onPick={(prompt) => setDraftGoal(prompt)}
					/>}
					<form className="wf-plan-form" onSubmit={(event) => { event.preventDefault(); void askPlanner(); }}>
						<textarea className="input wf-draft-goal" rows={3} maxLength={PLAN_MESSAGE_LIMIT} aria-label="Message for workflow planner" placeholder={planMessages.length ? "Ask a follow-up or add a requirement…" : "What do you want this workflow to do?"} value={draftGoal} disabled={designBusy} onChange={(e) => setDraftGoal(e.target.value)} />
						<div className="wf-row">
							{!designBusy ? <>
								<button type="submit" className={planMessages.length ? "btn small" : "btn btn-primary small"} disabled={!draftGoal.trim()}>Ask AI</button>
								<button type="button" className={planMessages.length ? "btn btn-primary small" : "btn small"} disabled={!planMessages.length && !draftGoal.trim()} onClick={() => void runDraft()}>{activeDraft ? "Build revised draft" : "Build draft"}</button>
								{planMessages.length > 0 && <button type="button" className="btn btn-ghost small" onClick={() => { setPlanMessages([]); setPlanReference(undefined); setDraftGoal(""); setPlanError(""); setDraftFail(undefined); }}>Clear chat</button>}
							</> : <><span className="wf-spinner" aria-hidden="true" /><span role="status" className="small muted">{planning ? "Planning…" : "Building draft…"}</span><button type="button" className="btn btn-danger small" onClick={() => draftAbort.current?.abort()}>Stop</button></>}
						</div>
					</form>
					{planError && <div role="alert" className="small tone-bad">{planError}</div>}
					{draftFail && (
						<div className="wf-draft-fail" role="alert">
							<div className="small tone-bad">{draftFail.errors.join(" ")}</div>
							<details><summary className="small muted">Raw reply</summary><pre className="mono small wf-output">{draftFail.raw}</pre></details>
						</div>
					)}
				</div>
			)}
			{activeDraft && (
				<DraftBanner
					draft={activeDraft}
					busy={busy || designBusy}
					onAccept={(name) => setActiveDraft((d) => d ? acceptDraftCommand(d, name) : d)}
					onRemove={(name) => setActiveDraft((d) => d ? removeDraftCommand(d, name) : d)}
					onSave={saveDraft}
					onDiscard={discardDraft}
					onRestore={previousDraft ? () => {
						setActiveDraft(previousDraft);
						setVariableRows((rows) => ({ ...rows, [previousDraft.workflow.id]: Object.entries(previousDraft.workflow.vars) }));
						setPreviousDraft(undefined);
					} : undefined}
				/>
			)}
			{!workflow && <p className="muted">{loading ? "Loading workflows…" : "No workflows yet."}</p>}
			{workflow && <>
				{workflowNeedsModel && !props.model && <p className="tone-bad small" role="status">Load a model in LM Studio, then use Settings → Scan LM Studio models.</p>}
				<div className="wf-fields"><label>Name<input className="input" disabled={busy} value={workflow.name} onChange={(event) => edit({ ...workflow, name: event.target.value })} /></label><label className="wf-task" data-tutorial-target="task">Task for this run<input className="input" disabled={busy} value={workflow.task} onChange={(event) => edit({ ...workflow, task: event.target.value })} /></label>{workflow.steps.length > 0 && <><label>Start from<select className="input" disabled={busy || running} value={selectedFrom} onChange={(event) => setStartFrom((prev) => ({ ...prev, [workflow.id]: event.target.value }))}>{workflow.steps.map((step, i) => <option key={step.id} value={step.id}>{i + 1}. {step.name}</option>)}</select></label><label>Stop after<select className="input" disabled={busy || running} value={selectedTo} onChange={(event) => setStopAfter((prev) => ({ ...prev, [workflow.id]: event.target.value }))}>{workflow.steps.map((step, i) => <option key={step.id} value={step.id}>{i + 1}. {step.name}</option>)}</select></label></>}<div className="wf-actions" data-tutorial-target="run-button"><button type="button" className={`btn ${running && !evalView ? "btn-danger" : "btn-primary"}`} disabled={busy} onClick={evalView ? () => setRuns((previous) => { const next = { ...previous }; delete next[selected]; return next; }) : running ? stop : paused ? () => resume() : start}>{evalView ? "Clear the VerilogEval view" : mainText}</button>{paused && <button type="button" className="btn btn-danger" disabled={busy} onClick={stop}>Stop</button>}</div></div>
				{[errors[selected], saveErrors[selected], errors[""]].filter(Boolean).map((error, index) => <div key={index} role="alert" className="tone-bad">{error}</div>)}
				<div className="wf-row">
					<button type="button" className="wf-section-toggle" data-tutorial-target="variables" aria-expanded={varsOpen} onClick={() => setVarsOpen((v) => !v)}><span aria-hidden="true">{varsOpen ? "▾" : "▸"}</span><span className="label">Variables ({rows.filter(([name]) => name !== "").length})</span></button>
					<button type="button" className="wf-section-toggle" data-tutorial-target="protect" aria-expanded={protectOpen} onClick={() => setProtectOpen((v) => !v)}><span aria-hidden="true">{protectOpen ? "▾" : "▸"}</span><span className="label">Protected files ({(workflow.protect ?? []).length})</span></button>
				</div>
				{varsOpen && <div className="wf-variables">{rows.map(([name, value], index) => <div className="wf-variable" key={index}><label>Name<input className="input" disabled={busy} value={name} onChange={(event) => updateVariables(rows.map((row, n) => n === index ? [event.target.value, value] : row))} /></label><label>Value<input className="input" disabled={busy} value={value} onChange={(event) => updateVariables(rows.map((row, n) => n === index ? [name, event.target.value] : row))} /></label><button type="button" className="btn btn-ghost" disabled={busy} aria-label={`Remove variable ${name || index + 1}`} onClick={() => updateVariables(rows.filter((_, n) => n !== index))}>Remove</button></div>)}<div><button type="button" className="btn" disabled={busy} onClick={() => updateVariables([...rows, ["", ""]])}>Add variable</button></div><div className="small muted">Use {"{name}"} in tasks and commands. {"{task}"} is the task for this run.</div></div>}
				{protectOpen && <label className="wf-protect">Protected files<textarea className="input mono" rows={Math.min(4, Math.max(2, (workflow.protect ?? []).length))} disabled={busy} value={(workflow.protect ?? []).join("\n")} placeholder="One path or {variable} per line" onChange={(event) => edit({ ...workflow, protect: event.target.value.split(/\r?\n/).map((item) => item.trim()).filter(Boolean) })} /></label>}
				{!isDraft && <div><button type="button" className="btn btn-ghost" disabled={busy} onClick={deleteWorkflow}>Delete workflow</button></div>}
			</>}
			{!workflow && errors[""] && <div role="alert" className="tone-bad">{errors[""]}</div>}
		</section>
		{evalPlugin && workflow && showsEvalPanel(workflow) && <evalPlugin.EvalPanel key={workflow.id} workflow={workflow} server={props.server} model={props.model} busy={busy || isDraft || saved[selected] !== JSON.stringify(workflow)} show={(view) => {
			if (!mounted.current) return;
			setRuns((previous) => {
				const next = { ...previous };
				if (view) next[workflow.id] = view;
				else delete next[workflow.id];
				return next;
			});
		}} />}
		{workflow && <>
			<section className="card wf-authoring" aria-label="Workflow authoring">
				<div className="wf-authoring-bar">
					<div className="wf-view-switch" role="group" aria-label="Workflow view">
						<button type="button" className="btn btn-ghost" aria-pressed={workflowView === "steps"} onClick={() => setWorkflowView("steps")}>Steps</button>
						<button type="button" className="btn btn-ghost" aria-pressed={workflowView === "graph"} onClick={() => setWorkflowView("graph")}>Graph</button>
					</div>
					<div className="wf-authoring-actions">
						{workflowView === "graph" && <>
							<select className="input wf-add-step" aria-label="Add step" disabled={!canEditGraph} value="" onChange={(event) => {
								const type = event.target.value;
								if (type === "agent" || type === "command" || type === "research") addStep(type);
							}}>
								<option value="" disabled>+ Add step</option>
								<option value="agent">Agent</option>
								<option value="command">Command</option>
								<option value="research">Research</option>
							</select>
							<label className="wf-connection-mode">Connect <select className="input" disabled={!canEditGraph} value={connectionMode} onChange={(event) => {
								setConnectionMode(event.target.value === "parallel" ? "parallel" : "sequence");
								setGraphFeedback(undefined);
							}}><option value="sequence">Run after</option><option value="parallel">Run together</option></select></label>
						</>}
						<button type="button" className="btn btn-ghost wf-check-action" disabled={busy} onClick={checkSetup}>Check workflow</button>
					</div>
				</div>
				{workflowView === "graph" && graphFeedback?.id === workflow.id && <p className={`wf-authoring-feedback ${graphFeedback.error ? "tone-bad" : "muted"}`} role={graphFeedback.error ? "alert" : "status"}>{graphFeedback.text}</p>}
				{currentPreflight && <div className="wf-authoring-feedback" aria-live="polite">
					<div className="wf-row wf-between">
						<p className={currentPreflight.canRun ? "tone-ok" : "tone-bad"}>{currentPreflight.canRun ? "No setup errors found." : "Fix the workflow setup before running."}</p>
						{currentPreflight.issues.length > 0 && <button type="button" className="btn btn-dashed small" disabled={busy || designBusy} onClick={() => requestInterfaceFix(currentPreflight.issues.map((issue) => issue.message).join(" "))}>Plan interface fix</button>}
					</div>
					{currentPreflight.issues.map((issue, i) => <div key={i} className={issue.severity === "error" ? "tone-bad" : "tone-warn"}>
						{issue.stepId ? <button type="button" className="btn btn-ghost" onClick={() => showStep(issue.stepId!)}>{issue.message}</button> : issue.message}
					</div>)}
				</div>}
				{workflowView === "graph" && <WorkflowCanvas key={`${workflow.id}/${connectionMode}`} steps={workflow.steps} results={state?.steps ?? []} selectedId={graphStep?.id} open={inspectGraphStep} connect={canEditGraph ? connectSteps : undefined} mode={connectionMode} />}
			</section>
			{workflowView === "steps" && workflow.steps.length > 0 && <WorkflowGraph steps={workflow.steps} results={state?.steps ?? []} open={showStep} />}
			{(() => {
				const renderStepCard = (step: WorkflowStep, index: number, isOpen: boolean, toggle: () => void) => (
					<StepCard key={`${workflow.id}/${step.id}`} step={step} index={index} steps={workflow.steps} agents={props.config.agents} servers={props.config.servers} runServer={props.server} result={state?.steps.find((result) => result.stepId === step.id)} showResult={workflowView === "steps"} folder={run?.folder ?? props.folder} taskText={workflow.task} wiresharkButton={props.settings.wiresharkButton} line={run?.lines[step.id]} open={isOpen} canResume={!!canResume} busy={busy} register={(element) => { if (element) { element.dataset.tutorialTarget = `step:${step.id}`; cards.current.set(step.id, element); } else cards.current.delete(step.id); }} toggle={toggle} change={(next) => edit({ ...workflow, steps: workflow.steps.map((item) => item.id === next.id ? next : item) })} move={(direction) => {
						const steps = [...workflow.steps];
						const other = steps[index + direction];
						if (!other) return;
						steps[index] = other;
						steps[index + direction] = step;
						edit({ ...workflow, steps: steps.map((item, n) => {
							if (!item.onFail || steps.findIndex((target) => target.id === item.onFail?.goTo) <= n) return item;
							const { onFail: _, ...rest } = item;
							return rest;
						}) });
					}} remove={() => edit({ ...workflow, steps: removeStep(workflow.steps, step.id) })} resume={() => resume(step.id)} />
				);
				return <div className="wf-columns">
					<div className="wf-steps">
						{workflowView === "graph" ? (
							graphStep ? (
								<section key={graphStep.id} className="card wf-workflow" aria-label="Selected graph step">
									<div className="wf-row wf-between">
										<strong>{graphStep.name}</strong>
										<div className="wf-row">
											<button type="button" className="btn btn-dashed small" disabled={busy || designBusy} onClick={() => requestInterfaceFix(`Check and fix step "${graphStep.name}" (${graphStep.id}) and its neighboring connections/interfaces.`)}>Plan fix with AI</button>
											<button type="button" className="btn btn-ghost small" onClick={() => setGraphSelection(undefined)}>Close</button>
										</div>
									</div>
									<label>Parallel group <input key={graphStep.id} className="input" disabled={!canEditGraph} value={graphStep.parallel ?? ""} onChange={(event) => {
										const group = event.target.value;
										const steps = workflow.steps.map((step) => {
											if (step.id !== graphStep.id) return step;
											const updated = { ...step };
											if (group) updated.parallel = group;
											else delete updated.parallel;
											return updated;
										});
										edit({ ...workflow, steps });
									}} /></label>
									{renderStepCard(graphStep, workflow.steps.findIndex((s) => s.id === graphStep.id), true, () => setGraphSelection(undefined))}
									<GraphAttemptPanel key={`${run?.id ?? workflow.id}/${graphStep.id}`} folder={run?.folder ?? props.folder} attempts={(graphEvidence?.runId === run?.id ? graphEvidence?.value : graphEvidenceFromSnapshot(state))?.get(graphStep.id) ?? []} />
								</section>
							) : (
								<p className="muted">Select a node in the graph to view or edit its settings.</p>
							)
						) : (
							<>
								{workflow.steps.length === 0 && <p className="muted">This workflow has no steps yet. Add a step to begin.</p>}
								{workflow.steps.map((step, index) => renderStepCard(step, index, open[`${selected}/${step.id}`] ?? false, () => setOpen((previous) => ({ ...previous, [`${selected}/${step.id}`]: !previous[`${selected}/${step.id}`] }))))}
								<button type="button" className="btn btn-dashed wf-add" disabled={!canEditGraph} onClick={() => addStep("agent")}>Add step</button>
							</>
						)}
					</div>
				<aside className="wf-panel">
					{run?.question && state?.status === "waiting" && <QuestionCard key={run.question.id} question={run.question} answer={(text) => api.answerRun(run.id, run.question!.id, text)} />}
					<div className="wf-counts">{[["Round", state?.round ?? "—"], ["Agent steps run", counts.agent], ["Command steps run", counts.command]].map(([label, value]) => <div className="card wf-stat" key={label}><span className="small muted">{label}</span><strong>{value}</strong></div>)}</div>
					<section className="card wf-panel-card"><span className="label">Result</span>{run?.lastCommand ? <><div>{run.lastCommand.name}</div><pre className="mono wf-output">{run.lastCommand.result.text.split("\n").map((line, index) => <span key={index} className={/FAIL|error/i.test(line) ? "tone-bad" : /PASS/.test(line) ? "tone-ok" : ""}>{line}{"\n"}</span>)}</pre></> : <p className="muted">Nothing yet. The output of the last command step shows up here.</p>}</section>
					<section className="card wf-panel-card"><span className="label">Rounds</span>{state?.log.length ? <div className="wf-log">{state.log.map((line, index) => <div key={index}>{line}</div>)}</div> : <p className="muted">Nothing yet. Each loop back and each finished round is listed here.</p>}</section>
					<div className="small muted wf-folder">{run?.folder ?? props.folder}</div>
				</aside>
			</div>;
			})()}
			<WorkflowUses workflow={workflow} agents={agentDetails} unavailable={agentsError} />
		</>}
		<section className="card wf-workflow wf-past-runs">
			<div className="wf-row wf-between">
				<button type="button" className="wf-section-toggle" aria-expanded={pastRunsOpen} onClick={() => setPastRunsOpen((value) => !value)}><span aria-hidden="true">{pastRunsOpen ? "▾" : "▸"}</span><span className="label">Past runs ({pastRuns.length})</span></button>
				{pastRunsOpen && <button type="button" className="btn btn-ghost" disabled={busy} onClick={refreshPastRuns}>Refresh</button>}
			</div>
			{pastRunsOpen && (pastRuns.length === 0 ? <p className="muted">No saved runs yet.</p> : (
				<div className="wf-eval-table" role="table" aria-label="Past runs">
					<div className="wf-eval-row wf-eval-head" role="row"><span role="columnheader">Workflow</span><span role="columnheader">Task</span><span role="columnheader">Status</span><span role="columnheader">Started</span><span role="columnheader">Seconds</span><span role="columnheader">Actions</span></div>
					{pastRuns.map((item) => (
						<div className="wf-eval-row" role="row" key={item.id}>
							<span className="small">{item.workflowName}</span>
							<span className="small muted">{item.taskLine || "—"}</span>
							<span className={`small ${item.status === "done" ? "tone-ok" : item.status === "failed" ? "tone-bad" : item.status === "interrupted" || item.status === "paused" ? "tone-warn" : "muted"}`}>{item.status}</span>
							<span className="small muted">{new Date(item.startedAt).toLocaleString()}</span>
							<span className="small muted">{Math.round(item.seconds)}s</span>
							<span className="wf-row">
								<button type="button" className="btn btn-ghost" disabled={busy} onClick={() => void openPastRun(item.id)}>Open</button>
								{item.status !== "running" && item.status !== "waiting" && <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => void deletePastRun(item.id)}>Delete</button>}
							</span>
						</div>
					))}
				</div>
			))}
		</section>
		{openedPastRun && (
			<section className="card wf-workflow wf-past-run-details" aria-label="Past run details">
				<div className="wf-row wf-between">
					<div className="wf-row">
						<span className="label">Past run (read-only): {openedPastRun.workflow.name}</span>
						<span className={`pill ${runStatus(openedPastRun.state as unknown as typeof state, openedPastRun.workflow.steps).tone}`}>{runStatus(openedPastRun.state as unknown as typeof state, openedPastRun.workflow.steps).text}</span>
					</div>
					<div className="wf-row">
						{canResumePastRun(openedPastRun.state.status) && <button type="button" className="btn btn-primary" disabled={busy} onClick={() => resumePastRun(openedPastRun)}>Resume</button>}
						<button type="button" className="btn btn-ghost" onClick={() => setOpenedPastRun(undefined)}>Close</button>
					</div>
				</div>
				<div className="small muted">Task: {openedPastRun.task || "—"} · Folder: {openedPastRun.folder}</div>
				{openedPastRun.state.factory && <FactoryRunPanel factory={openedPastRun.state.factory} verified={openedPastRun.state.status === "done" && !!openedPastRun.state.verifiedCandidate} />}
				{openedPastRun.state.factory && openedPastRun.endedAt && <FactoryObservations key={openedPastRun.id} runId={openedPastRun.id} factory={openedPastRun.state.factory} />}
				<WorkflowCanvas key={openedPastRun.id} steps={openedPastRun.workflow.steps} results={openedPastRun.state.steps} open={setPastGraphStep} />
				{pastGraphStep && <section aria-label="Saved step evidence">
					<strong>{openedPastRun.workflow.steps.find((step) => step.id === pastGraphStep)?.name}</strong>
					<GraphAttemptPanel key={`${openedPastRun.id}/${pastGraphStep}`} folder={openedPastRun.folder} attempts={graphEvidenceFromSaved(openedPastRun.state, openedPastRun.stepAttempts).get(pastGraphStep) ?? []} />
				</section>}
				<div className="wf-columns">
					<div className="wf-steps">
						{openedPastRun.workflow.steps.map((step, index) => (
							<StepCard key={`past/${openedPastRun.id}/${step.id}`} step={step} index={index} steps={openedPastRun.workflow.steps} agents={props.config.agents} servers={props.config.servers} result={openedPastRun.state.steps.find((r) => r.stepId === step.id)} folder={openedPastRun.folder} taskText={openedPastRun.task} wiresharkButton={props.settings.wiresharkButton} open={true} canResume={false} busy={true} register={() => {}} toggle={() => {}} change={() => {}} move={() => {}} remove={() => {}} resume={() => {}} />
						))}
					</div>
					<aside className="wf-panel">
						<div className="wf-counts">{[["Round", openedPastRun.state.round], ["Agent steps run", countRuns(openedPastRun.workflow.steps, openedPastRun.state.steps).agent], ["Command steps run", countRuns(openedPastRun.workflow.steps, openedPastRun.state.steps).command]].map(([label, value]) => <div className="card wf-stat" key={label}><span className="small muted">{label}</span><strong>{value}</strong></div>)}</div>
						<section className="card wf-panel-card"><span className="label">Rounds</span>{openedPastRun.state.log.length ? <div className="wf-log">{openedPastRun.state.log.map((line, index) => <div key={index}>{line}</div>)}</div> : <p className="muted">No log entries.</p>}</section>
					</aside>
				</div>
			</section>
		)}
	</div>;
}
