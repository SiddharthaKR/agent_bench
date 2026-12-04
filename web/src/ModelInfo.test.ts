import { expect, it } from "vitest";
import { modelInfoRows } from "./ModelInfo.tsx";

const value = (rows: { label: string; value: string }[], label: string) => rows.find((row) => row.label === label)?.value;

it("shows the settings the server runs with, and the context a session will use", () => {
	const server = { id: "mac-gptoss", baseUrl: "http://172.20.1.187:1234/v1", model: "x", isLmStudio: true, temperature: 0.2, maxTokens: 32768, reasoningEffort: "high", seconds: 3600 };
	const rows = modelInfoRows(server, "openai/gpt-oss-120b", 65536);
	expect(value(rows, "Model")).toBe("openai/gpt-oss-120b");
	expect(value(rows, "Context")).toBe("65,536 (loaded in LM Studio)");
	expect(value(rows, "Temperature")).toBe("0.2");
	expect(value(rows, "Max reply tokens")).toBe("32,768");
	expect(value(rows, "Reasoning effort")).toBe("high");
	expect(value(rows, "Step time limit")).toBe("3,600 s");
	// config.json wins over LM Studio, as in the session.
	expect(value(modelInfoRows({ ...server, contextTokens: 16384 }, "m", 65536), "Context")).toBe("16,384 (config.json)");
});

it("names the defaults when nothing is set", () => {
	const rows = modelInfoRows({ id: "local", baseUrl: "http://localhost:11434/v1", model: "gemma" }, "gemma", undefined);
	expect(value(rows, "Context")).toBe("32,768 (default; set contextTokens)");
	expect(value(rows, "Temperature")).toBe("server default");
	expect(value(rows, "Max reply tokens")).toBe("server default");
	expect(rows.some((row) => row.label === "Reasoning effort")).toBe(false);
});
