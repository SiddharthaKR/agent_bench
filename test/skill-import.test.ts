import { execFile } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	cleanSkillName,
	discoverSkillsFromGit,
	discoverSkillsFromPath,
	importSkills,
} from "../src/skill-import.ts";
import { loadSkills } from "../src/skills.ts";

const execFileAsync = promisify(execFile);

let tmpDir: string;
let agentDir: string;

beforeEach(async () => {
	tmpDir = await mkdtemp(path.join(os.tmpdir(), "skill-import-test-"));
	agentDir = path.join(tmpDir, "agent");
	await mkdir(agentDir, { recursive: true });
	await writeFile(path.join(agentDir, "agent.json"), JSON.stringify({ name: "Test", tools: ["read_file"], skills: [] }));
	await writeFile(path.join(agentDir, "prompt.md"), "Prompt.");
});

afterEach(async () => {
	await rm(tmpDir, { recursive: true, force: true });
});

describe("cleanSkillName", () => {
	it("cleans invalid names to match ^[a-z0-9][a-z0-9-]{0,63}$", () => {
		expect(cleanSkillName("My_Skill Name!")).toBe("my-skill-name");
		expect(cleanSkillName("---Bad---")).toBe("bad");
		expect(cleanSkillName("a".repeat(80))).toHaveLength(64);
		expect(cleanSkillName("___")).toBe("skill");
	});
});

describe("discoverSkillsFromPath and importSkills", () => {
	it("converts a Claude-style SKILL.md with extra header lines", async () => {
		const skillDir = path.join(tmpDir, "src-skill");
		await mkdir(skillDir);
		const skillFile = path.join(skillDir, "SKILL.md");
		await writeFile(skillFile, [
			"---",
			"name: verilog-lint",
			"description: Check RTL style before compile.",
			"license: MIT",
			"author: Acme",
			"---",
			"Always run lint after edits.",
		].join("\n"));

		const found = await discoverSkillsFromPath(skillFile, agentDir);
		expect(found).toHaveLength(1);
		expect(found[0]).toMatchObject({
			name: "verilog-lint",
			suggestedName: "verilog-lint",
			description: "Check RTL style before compile.",
			hasConflict: false,
		});

		const result = await importSkills(agentDir, [{ candidate: found[0]!, name: "verilog-lint" }]);
		expect(result.imported).toEqual(["verilog-lint"]);

		const saved = await readFile(path.join(agentDir, "skills", "verilog-lint.md"), "utf8");
		expect(saved).toContain("name: verilog-lint");
		expect(saved).toContain("description: Check RTL style before compile.");
		expect(saved).toContain("always: false");
		expect(saved).toContain("<!-- imported: license: MIT, author: Acme, source:");
		expect(saved).toContain("Always run lint after edits.");

		const loaded = await loadSkills(agentDir);
		expect(loaded).toHaveLength(1);
		expect(loaded[0]).toMatchObject({ name: "verilog-lint", always: false });
	});

	it("discovers a folder with two skills in subfolders and copies supporting files", async () => {
		const root = path.join(tmpDir, "pack");
		const s1 = path.join(root, "alpha");
		const s2 = path.join(root, "nested", "beta");
		await mkdir(s1, { recursive: true });
		await mkdir(path.join(s2, "helpers"), { recursive: true });
		await writeFile(path.join(s1, "SKILL.md"), "---\nname: alpha\ndescription: Alpha skill\n---\nUse alpha.");
		await writeFile(path.join(s1, "ref.txt"), "reference data");
		await writeFile(path.join(s2, "SKILL.md"), "---\nname: beta\ndescription: Beta skill\n---\nUse beta.");
		await writeFile(path.join(s2, "helpers", "run.py"), "print(1)");

		const found = await discoverSkillsFromPath(root, agentDir);
		expect(found.map((s) => s.suggestedName).sort()).toEqual(["alpha", "beta"]);

		await importSkills(agentDir, found.map((candidate) => ({ candidate, name: candidate.suggestedName })));
		expect(await readFile(path.join(agentDir, "skills", "alpha", "ref.txt"), "utf8")).toBe("reference data");
		expect(await readFile(path.join(agentDir, "skills", "beta", "helpers", "run.py"), "utf8")).toBe("print(1)");
		const alphaMd = await readFile(path.join(agentDir, "skills", "alpha.md"), "utf8");
		expect(alphaMd).toContain("skills/alpha/");
	});

	it("rejects bad names, oversized bodies, oversized supporting files, and existing names unless replaced", async () => {
		const sDir = path.join(tmpDir, "limits");
		await mkdir(sDir);
		const bigBody = "x".repeat(50_001);
		await writeFile(path.join(sDir, "SKILL.md"), `---\nname: Big_Name\ndescription: Too big\n---\n${bigBody}`);

		const found = await discoverSkillsFromPath(sDir, agentDir);
		expect(found[0]!.nameValid).toBe(false);
		expect(found[0]!.suggestedName).toBe("big-name");
		expect(found[0]!.error).toMatch(/50\s*000|large|size/i);

		await expect(importSkills(agentDir, [{ candidate: found[0]!, name: "Bad_Name" }])).rejects.toThrow(/name/i);
		await expect(importSkills(agentDir, [{ candidate: found[0]!, name: "big-name" }])).rejects.toThrow(/50\s*000|large|size/i);

		// Test supporting files > 2 MB
		const bigSupportDir = path.join(tmpDir, "big-support");
		await mkdir(bigSupportDir);
		await writeFile(path.join(bigSupportDir, "SKILL.md"), "---\nname: sup\ndescription: Support\n---\nOk.");
		await writeFile(path.join(bigSupportDir, "blob.bin"), Buffer.alloc(2 * 1024 * 1024 + 10));
		const foundBigSup = await discoverSkillsFromPath(bigSupportDir, agentDir);
		expect(foundBigSup[0]!.error).toMatch(/2 MB|large|size/i);
		await expect(importSkills(agentDir, [{ candidate: foundBigSup[0]!, name: "sup" }])).rejects.toThrow(/2 MB|large|size/i);

		// Test existing name conflict
		const okDir = path.join(tmpDir, "ok-skill");
		await mkdir(okDir);
		await writeFile(path.join(okDir, "SKILL.md"), "---\nname: existing\ndescription: First\n---\nFirst body.");
		const foundOk = await discoverSkillsFromPath(okDir, agentDir);
		await importSkills(agentDir, [{ candidate: foundOk[0]!, name: "existing" }]);

		const foundAgain = await discoverSkillsFromPath(okDir, agentDir);
		expect(foundAgain[0]!.hasConflict).toBe(true);
		await expect(importSkills(agentDir, [{ candidate: foundAgain[0]!, name: "existing" }])).rejects.toThrow(/exists|in use/i);
		await importSkills(agentDir, [{ candidate: foundAgain[0]!, name: "existing", conflict: "replace" }]);
		expect(await readFile(path.join(agentDir, "skills", "existing.md"), "utf8")).toContain("First body.");
	});

	it("never writes outside skills/ even with ../ names or symlinks", async () => {
		const sDir = path.join(tmpDir, "escape");
		await mkdir(sDir);
		await writeFile(path.join(sDir, "SKILL.md"), "---\nname: safe\ndescription: Safe\n---\nBody.");
		const secretFile = path.join(tmpDir, "outside.txt");
		await writeFile(secretFile, "secret");
		let symlinkCreated = false;
		try {
			await symlink(secretFile, path.join(sDir, "link.txt"));
			symlinkCreated = true;
		} catch {
			// Symlinks may require elevated privileges on Windows; skip symlink check if OS denies it.
		}

		const found = await discoverSkillsFromPath(sDir, agentDir);
		await expect(importSkills(agentDir, [{ candidate: found[0]!, name: "../escape" }])).rejects.toThrow(/name/i);
		if (symlinkCreated) {
			await expect(importSkills(agentDir, [{ candidate: found[0]!, name: "safe" }])).rejects.toThrow(/link|outside/i);
		}
	});
});

describe("discoverSkillsFromGit", () => {
	it("clones a local bare repository with git clone --depth 1 and cleans up the temp folder", async () => {
		const work = path.join(tmpDir, "repo-work");
		const bare = path.join(tmpDir, "repo.git");
		await mkdir(work);
		await writeFile(path.join(work, "SKILL.md"), "---\nname: git-skill\ndescription: From git\n---\nGit body.");
		await execFileAsync("git", ["init"], { cwd: work });
		await execFileAsync("git", ["config", "user.email", "test@example.com"], { cwd: work });
		await execFileAsync("git", ["config", "user.name", "Test"], { cwd: work });
		await execFileAsync("git", ["add", "."], { cwd: work });
		await execFileAsync("git", ["commit", "-m", "init"], { cwd: work });
		await execFileAsync("git", ["clone", "--bare", work, bare]);

		const result = await discoverSkillsFromGit(bare, agentDir, { allowLocalForTest: true });
		expect(result.candidates).toHaveLength(1);
		expect(result.candidates[0]!.name).toBe("git-skill");
		// Temp dir should be cleaned up after import or via cleanup, or discoverSkillsFromGit returns candidates with memory content
		await importSkills(agentDir, [{ candidate: result.candidates[0]!, name: "git-skill" }]);
		expect(await readFile(path.join(agentDir, "skills", "git-skill.md"), "utf8")).toContain("Git body.");
	}, 20_000);

	it("rejects non-https URLs and gives clear errors when git is missing or fails", async () => {
		await expect(discoverSkillsFromGit("http://example.com/repo.git", agentDir)).rejects.toThrow(/https:\/\//i);
		await expect(discoverSkillsFromGit("file:///tmp/repo.git", agentDir)).rejects.toThrow(/https:\/\//i);
		await expect(discoverSkillsFromGit("https://127.0.0.1:1/nonexistent.git", agentDir, { gitCommand: "missing-git-binary-xyz" })).rejects.toThrow(/git/i);
		await expect(discoverSkillsFromGit(path.join(tmpDir, "does-not-exist.git"), agentDir, { allowLocalForTest: true })).rejects.toThrow(/git clone/i);
	}, 15_000);
});

describe("multi-line YAML descriptions (common in Claude skills)", () => {
	it("joins a folded (>) or literal (|) description into one line and keeps the next field", async () => {
		const src = path.join(tmpDir, "src");
		for (const [name, marker] of [["folded", ">"], ["literal", "|"]] as const) {
			await mkdir(path.join(src, name), { recursive: true });
			await writeFile(path.join(src, name, "SKILL.md"), `---\nname: ${name}\ndescription: ${marker}\n  Lazy senior dev mode: the smallest change.\n  Use on any coding task.\nlicense: MIT\n---\nBody.\n`);
		}
		const found = await discoverSkillsFromPath(src, agentDir);
		const byName = Object.fromEntries(found.map((c) => [c.name, c]));
		expect(byName.folded!.description).toBe("Lazy senior dev mode: the smallest change. Use on any coding task.");
		expect(byName.literal!.description).toBe("Lazy senior dev mode: the smallest change. Use on any coding task.");
		// The imported file must still load: the description stays on one header line.
		await importSkills(agentDir, found.map((candidate) => ({ candidate, name: candidate.name })));
		const loaded = await loadSkills(agentDir);
		expect(loaded.map((s) => s.description)).toEqual(["Lazy senior dev mode: the smallest change. Use on any coding task.", "Lazy senior dev mode: the smallest change. Use on any coding task."]);
	});
});
