import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { AgentStep } from "../../../src/shared/api.ts";
import { StepCard } from "./StepCard.tsx";

vi.mock("../eval-plugin.ts", () => ({ getEvalPlugin: () => null }));

it("shows the saved fallback server, model and retry time separately from the primary route", () => {
	const step: AgentStep = {
		id: "repair", name: "Repair", type: "agent", agent: "fpga", task: "Repair the RTL.",
		server: "main", model: "small", retry: { server: "backup", model: "larger", maxSeconds: 90 },
	};
	const noop = () => {};
	const html = renderToStaticMarkup(<StepCard
		step={step} index={0} steps={[step]} agents={[]} servers={[]} runServer="main"
		open canResume={false} busy={false}
		register={noop} toggle={noop} change={noop} move={noop} remove={noop} resume={noop}
	/>);
	expect(html).toContain("Retry &amp; fallback options");
	expect(html).toContain("Fallback server");
	expect(html).toContain('value="backup" selected=""');
	expect(html).toContain('value="larger"');
	expect(html).toContain('value="small"');
	expect(html).toContain("Retry time limit, seconds");
	expect(html).toContain('value="90"');
});
