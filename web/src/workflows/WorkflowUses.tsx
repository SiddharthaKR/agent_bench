import type { AgentDetail } from "../../../src/shared/agents.ts";
import type { Workflow } from "../../../src/shared/api.ts";
import { describeWorkflowUses } from "./uses.ts";

interface Props {
	workflow: Workflow;
	agents: AgentDetail[];
	unavailable?: boolean;
}

/** Compact breakdown of the agents, skills, MCP servers, tools, and helpers each step uses. */
export function WorkflowUses({ workflow, agents, unavailable = false }: Props) {
	const items = describeWorkflowUses(workflow, agents);
	return (
		<section className="card wf-workflow wf-uses" aria-label="What this workflow uses">
			<details open>
				<summary className="small">What this workflow uses</summary>
				{unavailable && <div className="small muted wf-uses-note">Agent details unavailable</div>}
				{items.length === 0 ? (
					<p className="small muted">No steps yet.</p>
				) : (
					<div className="wf-uses-list">
						{items.map((item) => (
							<div className="wf-uses-step small" key={item.id}>
								<div>
									<strong>Step {item.stepNumber} · {item.name}</strong>
									{!item.enabled && <span className="muted"> (disabled)</span>}
								</div>
								{item.type === "agent" ? (
									<>
										<div>Agent: {item.agentName ? `${item.agentName} (${item.agentId})` : item.agentId || "none"}</div>
										<div>Skills: {item.skills?.length ? item.skills.join(", ") : "none"}</div>
										<div>MCP servers: {item.mcpServers?.length ? item.mcpServers.join(", ") : "none"}</div>
										<div>Tools ({item.tools?.length ?? 0}): <span className="mono small">{item.tools?.length ? item.tools.join(", ") : "none"}</span></div>
										<div>Helpers: {item.helpers?.length ? item.helpers.join(", ") : "none"}</div>
										{item.reference && <div>{item.reference}</div>}
									</>
								) : item.type === "research" ? (
									<>
										<div>{item.summary}</div>
										<div>Tools ({item.tools?.length ?? 0}): <span className="mono small">{item.tools?.length ? item.tools.join(", ") : "none"}</span></div>
									</>
								) : item.type === "command" ? (
									<div>Command: <span className="mono small">{item.command || "none"}</span></div>
								) : (
									<div>{item.summary}</div>
								)}
								{item.onFail && <div className="muted">{item.onFail}</div>}
							</div>
						))}
					</div>
				)}
			</details>
		</section>
	);
}
