import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { AgentStep, CommandStep, Workflow } from "../../../src/shared/api.ts";
import { FactoryPanel } from "./FactoryPanel.tsx";
import { StepCard } from "./StepCard.tsx";

vi.mock("../eval-plugin.ts", () => ({ getEvalPlugin: () => null }));

const agent: AgentStep = { id: "repair", name: "Repair", type: "agent", agent: "fpga", task: "Fix", retry: { server: "backup" } };
const sim: CommandStep = { id: "sim", name: "Simulate", type: "command", command: ["sim"], onFail: { goTo: "repair", maxRounds: 2 } };
const workflow: Workflow = { id: "f", name: "F", task: "", vars: {}, factory: { version: 1, goal: "goal.json" }, steps: [agent, sim] };
const noop = () => {};

function find(node: ReactNode, match: (props: Record<string, any>) => boolean, found: ReactElement<any>[] = []) {
	if (Array.isArray(node)) node.forEach(child => find(child, match, found));
	else if (isValidElement(node)) {
		const element = node as ReactElement<any>;
		if (match(element.props)) found.push(element);
		find(element.props.children, match, found);
	}
	return found;
}
// The panel has no hooks, so calling it yields its element tree and lets a test drive each handler.
function drive(label: string, value: unknown, source: Workflow = workflow, run?: Parameters<typeof FactoryPanel>[0]["run"]) {
	const change = vi.fn();
	const tree = FactoryPanel({ workflow: source, run, servers: [], disabled: false, change });
	const [control] = find(tree, props => props["aria-label"] === label);
	expect(control, label).toBeDefined();
	const target = typeof value === "boolean" ? { checked: value, value: "" } : { value, checked: false };
	control!.props.onChange({ target });
	return change.mock.calls[0]?.[0] as Workflow;
}

it("renders only for factory workflows and shows nothing otherwise", () => {
	const props = { servers: [], disabled: false, change: noop };
	expect(renderToStaticMarkup(<FactoryPanel workflow={workflow} {...props} />)).toContain("Factory settings");
	expect(renderToStaticMarkup(<FactoryPanel workflow={{ ...workflow, factory: undefined }} {...props} />)).toBe("");
});

it("writes each setting to its own field and clears it back to the default", () => {
	expect(drive("Factory mode", "yolo").factory).toMatchObject({ mode: "yolo" });
	expect(drive("Error hints", false).factory).toMatchObject({ errorHints: false });
	const off = { ...workflow, factory: { ...workflow.factory!, errorHints: false, think: false, timeScale: 2 } };
	expect(drive("Error hints", true, off).factory).not.toHaveProperty("errorHints");
	expect(drive("Time scale", "0.5").factory).toMatchObject({ timeScale: 0.5 });
	expect(drive("Time scale", "", off).factory).not.toHaveProperty("timeScale");
	expect(drive("Disable thinking", true).factory).toMatchObject({ think: false });
	expect(drive("Disable thinking", false, off).factory).not.toHaveProperty("think");
});

it("edits per-step options on the right step", () => {
	expect(drive("Try one plain attempt first: Repair", true).steps[0]).toMatchObject({ cheapFirst: true });
	const cheap = { ...workflow, steps: [{ ...agent, cheapFirst: true }, sim] };
	expect(drive("Try one plain attempt first: Repair", false, cheap).steps[0]).not.toHaveProperty("cheapFirst");
	expect(drive("Send failures to the file's owner: Simulate", true).steps[1]).toMatchObject({ onFail: { goTo: "repair", maxRounds: 2, routeByOutput: true } });
	expect(drive("Waveform file: Simulate", "sim.vcd").steps[1]).toMatchObject({ vcd: "sim.vcd" });
	const withVcd = { ...workflow, steps: [agent, { ...sim, vcd: "sim.vcd" }] };
	expect(drive("Waveform file: Simulate", "", withVcd).steps[1]).not.toHaveProperty("vcd");
});

it("adds, edits and removes board facts and shows what the last run resolved", () => {
	const change = vi.fn();
	const tree = FactoryPanel({ workflow, servers: [], disabled: false, change });
	find(tree, props => props.children === "Add fact")[0]!.props.onClick();
	expect(change.mock.calls[0]![0].factory.facts).toEqual([{ id: "", source: "", pattern: "" }]);
	const withFacts = { ...workflow, factory: { ...workflow.factory!, facts: [{ id: "part", source: "a.tcl", pattern: "(x)" }, { id: "gone", source: "b.tcl", pattern: "(y)" }] } };
	expect(drive("Fact 1 source file", "c.tcl", withFacts).factory!.facts![0]).toEqual({ id: "part", source: "c.tcl", pattern: "(x)" });
	const removed = vi.fn();
	find(FactoryPanel({ workflow: withFacts, servers: [], disabled: false, change: removed }), props => props["aria-label"] === "Remove fact part")[0]!.props.onClick();
	expect(removed.mock.calls[0]![0].factory.facts).toEqual([withFacts.factory.facts![1]]);
	const html = renderToStaticMarkup(<FactoryPanel workflow={withFacts} servers={[]} disabled={false} change={noop}
		run={{ facts: [{ id: "part", value: "xc7a35t", source: "a.tcl" }, { id: "clk", value: "100", source: "p.json" }], missingFacts: ["gone"] }} />);
	expect(html).toContain("xc7a35t");
	expect(html).toContain("missing");
	expect(html).toContain("clk (project.json)");
});

it("moves retry/fallback and failure routing out of step cards for factory workflows only", () => {
	const card = (step: AgentStep | CommandStep, factory: boolean) => renderToStaticMarkup(<StepCard
		step={step} index={1} steps={[agent, sim]} agents={[]} servers={[]} factory={factory}
		open canResume={false} busy={false} register={noop} toggle={noop} change={noop} move={noop} remove={noop} resume={noop} />);
	expect(card(agent, false)).toContain("Retry &amp; fallback options");
	expect(card(agent, true)).not.toContain("Retry &amp; fallback options");
	expect(card(sim, false)).toContain("Prefer the agent that owns the file");
	expect(card(sim, true)).not.toContain("Prefer the agent that owns the file");
	expect(renderToStaticMarkup(<FactoryPanel workflow={workflow} servers={[]} disabled={false} change={noop} />)).toContain("Retry &amp; fallback options");
});
