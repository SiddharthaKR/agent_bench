# Fix group B: wrong results and failed operations

Read `briefs/fix-common.md` first. Your notes file letter is `b`.

Fix findings **#8, #10 to #16**, plus the laptop-config test:
- #8 RTL that fails to compile can get QUALITY PASS (`src/tools/quality.ts`). A non-zero exit or timeout from iverilog or verilator is an error finding with the compiler's message.
- #10 The 11th problem can flip the project tool's verdict (`src/project-tools.ts`). Decide ok from all problems; only cut the displayed list.
- #11 A successful command printing `Error count: 0` fails the workflow step (`src/workflow.ts` ~line 134). Do not treat summary lines that report zero errors/failures/mismatches as failures; keep catching real failures that exit 0 (e.g. `FAIL`, `ERROR: ...`, `Mismatches: 3`). Add tests for both.
- #12 The golden CSV check accepts blank cells and missing keyed rows (`src/calc/golden.ts`). Blank or non-numeric cells fail; in keyed mode every golden key must be present once.
- #13 compile/sim split a filename with spaces (`src/tools/compile.ts`). Accept an array of files; keep the old string form working.
- #14 Windows stop/timeout can leave commands running silently (`src/tools/exec.ts`, the stop path in `src/server/http.ts`). Check taskkill's result, report when the process tree could not be stopped, and make sure the caller always gets an answer within a bounded time.
- #15 Concurrent creates exceed the 12-terminal limit (`src/pty.ts`). Reserve a slot before the await; release it on failure.
- #16 The desktop launcher fails when the path has a space (`desktop/launch.mjs`). Spawn Electron's executable directly with an argument array; exit non-zero on spawn error or null status.
- Test `test/quality.test.ts` ~line 107 depends on the laptop's `config.local.json`. Make it use its own temporary config so it passes on every machine. Also remove the unused import at `test/quality.test.ts:2`.
