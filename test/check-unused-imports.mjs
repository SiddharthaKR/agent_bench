// Run directly with Node to audit the files covered by the import cleanup.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

const result = spawnSync(process.execPath, [
	"node_modules/typescript/bin/tsc", "--noEmit", "--noUnusedLocals", "--noUnusedParameters", "--pretty", "false",
], { encoding: "utf8" });
if (result.error) throw result.error;
const diagnostics = result.stdout.trim().split(/\r?\n/).filter(Boolean);
assert.ok(result.status === 0 || diagnostics.length > 0, result.stderr);
const scope = /^(src\/session|test\/(interface|saved-runs)\.test|examples\/eval\/test\/eval-(plugin|report)\.test)\.ts\(/;
assert.deepEqual(diagnostics.filter(line => scope.test(line)), []);
