import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	addWorktree,
	changedFiles,
	changedFilesWithStats,
	commitAll,
	createBranch,
	currentBranch,
	fileDiff,
	isRepo,
	removeWorktree,
	validateBranchName,
} from "../src/git.ts";

function hasGit(): boolean {
	try {
		execFileSync("git", ["--version"], { stdio: "ignore" });
		return true;
	} catch {
		return false;
	}
}

const gitAvailable = hasGit();
const tempDirs: string[] = [];

function makeTempDir(prefix = "ab-git-"): string {
	const dir = mkdtempSync(path.join(tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

function initRepo(): string {
	const dir = makeTempDir();
	execFileSync("git", ["init", "-b", "main"], { cwd: dir, stdio: "ignore" });
	execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir, stdio: "ignore" });
	execFileSync("git", ["config", "user.name", "Test User"], { cwd: dir, stdio: "ignore" });
	writeFileSync(path.join(dir, "a.txt"), "line 1\nline 2\n", "utf8");
	writeFileSync(path.join(dir, "b.txt"), "keep\n", "utf8");
	execFileSync("git", ["add", "-A"], { cwd: dir, stdio: "ignore" });
	execFileSync("git", ["commit", "-m", "init"], { cwd: dir, stdio: "ignore" });
	return dir;
}

afterEach(() => {
	while (tempDirs.length) {
		const dir = tempDirs.pop()!;
		rmSync(dir, { recursive: true, force: true });
	}
});

describe("git helpers in a project that is a subfolder of a repo", () => {
	it.skipIf(!gitAvailable)("lists only the subfolder's changes, with paths relative to it", async () => {
		const repo = initRepo();
		mkdirSync(path.join(repo, "fpga"));
		writeFileSync(path.join(repo, "fpga", "top.v"), "module top;\nendmodule\n", "utf8");
		execFileSync("git", ["add", "-A"], { cwd: repo, stdio: "ignore" });
		execFileSync("git", ["commit", "-m", "sub"], { cwd: repo, stdio: "ignore" });
		writeFileSync(path.join(repo, "fpga", "top.v"), "module top;\nwire a;\nendmodule\n", "utf8");
		writeFileSync(path.join(repo, "fpga", "new.v"), "module n; endmodule\n", "utf8");
		writeFileSync(path.join(repo, "a.txt"), "changed outside\n", "utf8");

		const sub = path.join(repo, "fpga");
		const files = await changedFiles(sub);
		expect(files.map((f) => f.path).sort()).toEqual(["new.v", "top.v"]);
		const stats = await changedFilesWithStats(sub);
		expect(stats.find((f) => f.path === "top.v")).toMatchObject({ added: 1, removed: 0 });
		expect(await fileDiff(sub, "top.v")).toContain("+wire a;");
	});
});

describe("git helpers", () => {
	it.skipIf(!gitAvailable)("detects repos vs non-repos and reads current branch", async () => {
		const nonRepo = makeTempDir("ab-nongit-");
		expect(await isRepo(nonRepo)).toBe(false);
		await expect(currentBranch(nonRepo)).rejects.toThrow(/not a git repository/i);

		const repo = initRepo();
		expect(await isRepo(repo)).toBe(true);
		expect(await currentBranch(repo)).toBe("main");
	});

	it.skipIf(!gitAvailable)("reports porcelain status kinds and unified diffs including untracked files", async () => {
		const repo = initRepo();
		writeFileSync(path.join(repo, "a.txt"), "line 1\nline 2 edited\nline 3\n", "utf8");
		rmSync(path.join(repo, "b.txt"));
		writeFileSync(path.join(repo, "c.txt"), "brand new\nfile\n", "utf8");
		writeFileSync(path.join(repo, "staged.txt"), "staged\n", "utf8");
		execFileSync("git", ["add", "staged.txt"], { cwd: repo, stdio: "ignore" });

		const files = await changedFiles(repo);
		expect(files).toEqual(expect.arrayContaining([
			{ path: "a.txt", kind: "M" },
			{ path: "b.txt", kind: "D" },
			{ path: "c.txt", kind: "?" },
			{ path: "staged.txt", kind: "A" },
		]));

		const modDiff = await fileDiff(repo, "a.txt");
		expect(modDiff).toContain("-line 2");
		expect(modDiff).toContain("+line 2 edited");
		expect(modDiff).toContain("+line 3");

		const untrackedDiff = await fileDiff(repo, "c.txt");
		expect(untrackedDiff).toContain("--- /dev/null");
		expect(untrackedDiff).toContain("+++ b/c.txt");
		expect(untrackedDiff).toContain("+brand new");
		expect(untrackedDiff).toContain("+file");
	});

	it.skipIf(!gitAvailable)("validates branch names, creates branches, and commits all changes", async () => {
		expect(validateBranchName("agent/fix-1")).toBe(true);
		expect(validateBranchName("-bad")).toBe(false);
		expect(validateBranchName("main")).toBe(false);
		expect(validateBranchName("agent/BadUpper")).toBe(false);
		expect(validateBranchName("agent/../escape")).toBe(false);

		const repo = initRepo();
		await expect(createBranch(repo, "-bad")).rejects.toThrow(/branch name/i);
		await expect(createBranch(repo, "main")).rejects.toThrow(/branch name/i);

		await createBranch(repo, "agent/sess-1");
		expect(await currentBranch(repo)).toBe("agent/sess-1");

		writeFileSync(path.join(repo, "new.txt"), "hello\n", "utf8");
		await commitAll(repo, "Add new file\n\nCheck: ok");
		expect(await changedFiles(repo)).toEqual([]);
	});

	it.skipIf(!gitAvailable)("adds and removes git worktrees", async () => {
		const repo = initRepo();
		const wtParent = makeTempDir("ab-wt-");
		const wtDir = path.join(wtParent, "a");
		mkdirSync(wtParent, { recursive: true });

		await expect(addWorktree(repo, "bad-branch", wtDir)).rejects.toThrow(/branch name/i);
		await addWorktree(repo, "agent/try-1-a", wtDir);
		expect(await isRepo(wtDir)).toBe(true);
		expect(await currentBranch(wtDir)).toBe("agent/try-1-a");

		await removeWorktree(repo, wtDir);
		await expect(isRepo(wtDir)).resolves.toBe(false);
	});
});
