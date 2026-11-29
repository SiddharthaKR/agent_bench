# Ideas group B: editor and safety

Read `briefs/idea-common.md`. Notes letter `b`. Other builders own E1, R2, A1, A2 (group A) and F1, F2, F3, C1 (group C).

- **U1** "Ask about selection" in the editor (`web/src/work/Editor.tsx`, Work chat draft in `web/src/work/WorkScreen.tsx`): puts relative path, line range and the selected text into the chat box as a draft; marks unsaved text; never sends by itself.
- **R1** Checkpoint restore preview with conflict detection (`src/checkpoints.ts`, its routes, and the restore UI in `web/src/work/Feed.tsx`/`safety.ts`): record the after-turn hash; before restoring, list files to restore / delete / conflict; on conflict keep the current file by default and offer a diff.
