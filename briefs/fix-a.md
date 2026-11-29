# Fix group A: data integrity and project boundaries

Read `briefs/fix-common.md` first. Your notes file letter is `a`.

Fix findings **#1 to #7**:
1. Switching folders can save an edit into the wrong project (`web/src/work/useFile.ts`, `web/src/App.tsx`). Each tab and queued write must remember the project folder it came from.
2. Linked paths (junctions/symlinks) escape the project (`src/tools/paths.ts`, `src/server/files.ts`, `src/tools/write_file.ts`). Use the real path of the root and of the target or its nearest existing parent; one shared helper for editor and agent tools.
3. The app's own `config.local.json` can be shown through file tree, search and file reads when the app repo is the project (`src/server/files.ts`). Hide that exact file (by its real path) from tree, search and content reads.
4. Concurrent MCP settings saves lose updates (`src/config.ts`). Serialize read-modify-write per file and write atomically (temp file + rename).
5. A failed delayed run-store write kills the server (`src/run-store.ts`). Catch at the timer, keep the run marked unsaved, log the error, remove a leftover `.tmp`.
6. One malformed saved run hides the whole history list (`src/run-store.ts` `listSavedWorkflowRuns`). Skip bad records (log which one).
7. In the packaged app, saving a workflow writes into the install folder (`src/engine.ts`). Save user workflows in the data folder; when reading, a user workflow with the same id overrides the shipped one; delete only removes user copies.
