import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { WaveView } from "./WaveView.tsx";

it("exposes stable anchors for the waveform view, signal list, and cursor plot", () => {
	const html = renderToStaticMarkup(createElement(WaveView, { folder: "/project", path: "counter.vcd" }));
	expect(html).toContain('data-contextual-target="rtl-wave-view"');
	expect(html).toContain('data-contextual-target="rtl-wave-signals"');
	expect(html).toContain('data-contextual-target="rtl-wave-cursor"');
});
