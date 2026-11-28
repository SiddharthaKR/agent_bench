# Notes, "Continue from" and session chips (approved design — build exactly this)

You work alone in your own git worktree and branch; nobody can answer questions. If a detail is open, choose the simplest option and list it in your notes under "Decisions to confirm".

Rules: TDD (test first, see it fail, then code). Never install or download packages. No git push. Do not touch `config.local.json`, `runs/`, `workflows/workflow-1.json`. Code easy for newcomers; UI text plain and short; compact VS Code style UI (see `web/src/theme.css`, `web/src/work/work.css`; buttons 22–26 px, hover = background change). One commit per feature: title `feat(area): ...`, body Why / What / Checked; no Co-Authored-By or "Generated with" lines. Notes in `docs/rounds/2026-11-29-memory.md`, committed last.

Background (read first): `src/session.ts` (system prompt: `readMemoryFile`, `NOTES_PATH`, `MEMORY_CAP`), `src/tools/update_notes.ts` (`MAX_NOTES_CHARS = 4000`), `src/context.ts` (compaction summarizer), `src/skill-learn.ts` (a one-off model call with `readReply`), `src/server/http.ts` (session routes), `src/engine.ts` `createSession`, `web/src/settings.tsx` (gear menu), `web/src/work/WorkScreen.tsx`, `web/src/work/Feed.tsx`, `web/src/work/SessionPicker.tsx`, `web/src/work/context-chips.tsx`.

## A. Project notes (`.agentbench/NOTES.md`)

1. **Settings (gear menu, `web/src/settings.tsx`)**: `loadNotes` "Load project notes in new sessions" (default **on**) and `notesLimit` "Notes limit" select 4000 / 8000 / 16000 (default **4000**). Old saved settings without these keep the defaults.
2. **Sessions use them**: `CreateSessionRequest` gets optional `loadNotes?: boolean` and `notesLimit?: number`; the web app sends the settings on create. When `loadNotes` is false the session does not add "## Project notes". The notes are read up to `notesLimit` (not the fixed `MEMORY_CAP`), and the agent's `update_notes` tool accepts up to `notesLimit` (pass it through the tool context; default 4000; tool text must say the real limit).
3. **Server (`src/notes.ts` + routes)**: `GET /api/notes?folder=` → `{ text }` ("" if none). `PUT /api/notes` `{ folder, text, limit }` → writes, refuses (400) over `limit`. `POST /api/notes/archive` `{ folder }` → moves NOTES.md to `.agentbench/notes-archive/<YYYY-MM-DD-HHMMSS>.md` (never overwrite) and returns its path; archived notes are never loaded. `POST /api/notes/draft` `{ folder, server, source }` → one model call (like skill-learn, using `readReply` so `<think>` is handled) that returns a short draft: the important decisions, fixes, code locations/snippets and results in `source`, as a few dated bullet lines, at most ~800 characters, no chatter. Pure helper `appendNote(existing, draft, date)` adds a `## <date>` block.
4. **Entry points (web)**: (a) a small "+ Notes" action under each agent answer in `Feed.tsx` → draft from that answer's text. (b) a small "Save chat to notes" button in the chat compose bar → draft from the whole chat (user and agent messages plus the list of changed files, trimmed to fit ~12 000 characters, newest kept).
5. **Notes dialog**: shows the draft in an editable box, the current notes in a second editable box, and "N / limit characters" for the result. "Add" appends the (edited) draft with a date and saves. Nothing is saved without Add. If the result would be over the limit, say so and offer three choices: **Trim** (edit the current notes box until it fits, then Add), **Start new notes** (archive the current notes, then save the draft as the new notes), **Raise the limit** (sets the gear setting to the next size, 8000 then 16000; only on the user's click). Show errors in the dialog.

## B. "Continue from" a session

1. **Session summary**: `GET /api/sessions/:id/summary` → `{ summary }`. One model call (the session's server) over its saved transcript that states, in at most ~1500 characters: what was asked, what was decided, which files changed, and the final result. Cache it in the session's folder with the session's `updatedAt`; reuse while unchanged. Reuse the compaction summarizer's prompt style where it fits.
2. **Continue**: in `SessionPicker` each row gets a third small action "↪" (aria-label `Continue from <title>`). It creates a new session (current agent, server and settings) with `continueFrom: <id>` in `CreateSessionRequest`; the new session's system prompt gets `## Earlier session: <title>` + the summary. Its chat shows a first note "Continuing from <title>" with the summary folded under it. Title it "<old title> (cont.)".

## C. Refer to a session in the chat (session chip)

1. Next to the file/selection chips, a small "+ Session" button opens the session list (reuse SessionPicker styles); picking one adds a chip "💬 <title>" with ×.
2. On send, the summary (B.1) is put before the message as `Earlier session "<title>":\n<summary>`, next to the file and selection context. **The session chip is used for one message, then removed** (so the summary is not repeated every turn). Several session chips are allowed.
3. The gear setting "Send open file and selection" does not affect session chips (they are explicit).

## Checks before you finish

`npx.cmd tsc --noEmit`, `npx.cmd tsc --noEmit -p web/tsconfig.json`, `npm.cmd run web:build`, and `timeout 900 npx.cmd vitest run --testTimeout=60000 --hookTimeout=60000` with `C:/iverilog/bin` on PATH. Tests must cover: settings defaults/parse; loadNotes off leaves notes out of the prompt; notes read and `update_notes` accept up to `notesLimit`; notes routes (write refused over limit, archive moves and never overwrites, archive not loaded); `appendNote`; draft route with a fake model (incl. a `<think>` block); summary route cached by `updatedAt`; `continueFrom` puts the summary in the new session's prompt; session chip text goes before the message once. Use fake model servers in tests (see `test/session.test.ts`), never a real one.
