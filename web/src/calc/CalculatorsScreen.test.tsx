import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { CalculatorsScreen } from "./CalculatorsScreen.tsx";

it("shows signed and unsigned fixed-point results in decimal and binary", () => {
	const html = renderToStaticMarkup(createElement(CalculatorsScreen, { folder: "C:/project" }));
	expect(html).toContain("Signed decimal");
	expect(html).toContain("Unsigned decimal");
	expect(html).toContain("Signed binary");
	expect(html).toContain("Unsigned binary");
	expect(html).toContain("0b0|100000000000000");
	expect(html).toContain("0b0100000000000000");
});
