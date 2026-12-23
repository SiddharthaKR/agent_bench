import path from "node:path";

/**
 * A cp filter that leaves out folders named runs inside the fixture, judged by the path relative to the fixture root,
 * so a checkout that itself sits under a folder named runs still copies everything else (Codex CR-06).
 */
export function outsideRuns(fixtureRoot: string): (src: string) => boolean {
	return (src) => !path.relative(fixtureRoot, src).split(/[\\/]/).includes("runs");
}
