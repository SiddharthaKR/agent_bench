/**
 * What the local server needs from the engine. The server is written against
 * these interfaces only, so it can be tested with fakes.
 */
import type {
	AppConfig,
	CreateSessionRequest,
	DraftWorkflowRequest,
	DraftWorkflowResponse,
	PlanWorkflowRequest,
	PlanWorkflowResponse,
	RunWorkflowRequest,
	SessionEvent,
	Workflow,
	WorkflowStarter,
	WorkflowEvent,
	WorkflowRunState,
} from "./api.ts";

/** One chat with one agent in one project folder. */
export interface Session {
	readonly id: string;
	/** Every event so far, so a browser that connects late can catch up. */
	readonly events: readonly SessionEvent[];
	/** Returns a function that removes the listener. */
	subscribe(listener: (event: SessionEvent) => void): () => void;
	/** A message from the user. Starts the agent, or steers it when it is already working. */
	/** request: what the user typed, when text also carries Work's context before it (REL3-G1). */
	send(text: string, request?: string): void;
	stop(): void;
	/** Accept or reject a proposed edit. */
	/** False when no change with this id is waiting (it was already decided, or the agent stopped). */
	resolve(proposalId: string, accept: boolean): boolean;
	setAskFirst(askFirst: boolean): void;
	setYolo?(yolo: boolean): void;
	answer?(questionId: string, text: string): boolean;
}

/** One run of a workflow. */
export interface WorkflowRun {
	readonly id: string;
	readonly events: readonly WorkflowEvent[];
	readonly state: WorkflowRunState;
	answer?(questionId: string, text: string): boolean;
	subscribe(listener: (event: WorkflowEvent) => void): () => void;
	/** Start from the first step. */
	start(): void;
	/** Continue after a pause, or run again from a given step after a failure or stop. */
	resume(fromStepId?: string): void;
	/** REL3-H3: pause at the next step boundary. False when the run is not working. Repeating it changes nothing. */
	requestPause?(): boolean;
	stop(): void;
}

export interface Engine {
	config(): Promise<AppConfig>;
	/** Models currently advertised by one OpenAI-compatible LM Studio endpoint. */
	listServerModels?(serverId: string): Promise<{ models: string[]; reachable: boolean; contexts?: Record<string, number> }>;
	createSession(request: CreateSessionRequest): Promise<Session>;
	listWorkflows(): Promise<Workflow[]>;
	listWorkflowStarters?(): Promise<WorkflowStarter[]>;
	addWorkflowStarter?(id: string): Promise<Workflow>;
	saveWorkflow(workflow: Workflow): Promise<void>;
	deleteWorkflow(id: string): Promise<void>;
	createWorkflowRun(request: RunWorkflowRequest): Promise<WorkflowRun>;
	draftNotes?(server: string, source: string): Promise<string>;
	summarizeSession?(server: string, transcript: string): Promise<string>;
	draftWorkflow?(request: DraftWorkflowRequest, signal?: AbortSignal): Promise<DraftWorkflowResponse>;
	planWorkflow?(request: PlanWorkflowRequest, signal?: AbortSignal): Promise<PlanWorkflowResponse>;
	suggestDraftModel?(serverId: string): Promise<{ suggestedDraft?: string }>;
	setServerDraftModel?(serverId: string, draftModel: string): Promise<void>;
}
