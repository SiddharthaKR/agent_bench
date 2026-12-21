import { describe, expect, it } from "vitest";
import { approvalLabel } from "./Feed.tsx";

describe("command approval label", () => {
	it("shows the factory plan card in English and Japanese", () => {
		expect(approvalLabel("Run factory task", "en")).toBe("Run factory task");
		expect(approvalLabel("Run factory task", "ja")).toBe("ファクトリータスクを実行");
		expect(approvalLabel(undefined, "ja")).toBe("コマンドを実行");
		expect(approvalLabel("Apply verified changes", "ja")).toBe("検証済みの変更を適用");
		// Host names and other unknown labels pass through unchanged.
		expect(approvalLabel("Run on lab-a", "ja")).toBe("Run on lab-a");
	});
});
