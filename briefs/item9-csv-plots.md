# Item 9: CSV summary, plots, and PNG export

## Scope and decisions

Implement plan item 9 from `docs/plan-big-models.md` (2026-11-29). This is a follow-up implementation brief; it does not authorize source edits in this preparation stage. Keep the existing dark/light theme, use SVG for interactive charts, add no dependencies, and preserve the current CSV text editor as the default view.

The app currently has reusable building blocks but no general CSV plot view or PNG export: `src/calc/golden.ts` parses unquoted CSV for golden comparisons, `src/calc/fixed.ts` converts a CSV column, workflow steps support agent/command and optional `judge`/`raw` special steps, session tool results can carry `netResult`, and network charts render SVG. The current `/api/file` PUT writes text, so it cannot safely write PNG bytes as-is.

## Acceptance criteria

### CSV summary

- Add an agent tool `csv_summary(path, columns?, golden?, limits?)`. Resolve every path inside the active project using the existing project-path guard. Reject malformed CSV, duplicate/missing headers, non-finite numeric cells, and invalid arguments with short, actionable errors.
- Return no more than 20 lines regardless of CSV size. Include the data row count and, for each requested numeric column, min, max, mean, and RMS.
- For configured limits, report the first sample rows crossing each bound (with CSV line numbers and values); cap the examples so output stays within the line budget.
- For optional golden comparison, accept row order or a selected key column and an absolute or LSB tolerance consistent with `golden_compare`. Report the first differing sample/column, got, want, and difference; do not silently treat blank cells or missing keyed rows as zero/matches. Reuse or extend the existing comparison logic instead of introducing divergent semantics.

### Plot generation and CSV viewing

- Add `csv_plot` for sessions and a selectable `csv_plot` workflow step. The tool/step takes a project CSV path, plot type, columns, optional X column, optional golden CSV/overlay, optional fixed-point Q format per plotted column, optional shared Y-axis settings, and grid visibility. Validate all selections against the CSV header and numeric data.
- Version-one plot types are line, step, and scatter/XY. XY requires an explicit X column and one or more Y columns; line and step use sample index unless an X column is selected. Histogram and FFT are out of scope.
- Return a bounded chart payload (series and labels, not the full CSV) so the session card and workflow step can render the same interactive SVG view as the network result card. Golden series use a distinguishable line treatment and legend. When Q is supplied, make the column's Q format and converted values interpretable without hiding the source values.
- Opening a `.csv` keeps the text editor available and adds a `Table` / `Plot` toggle in the CSV heading, parallel to the existing Markdown preview toggle. Table mode shows parsed headers/rows and handles large files with a bounded/virtualized view; plot mode reuses the shared plot renderer. Malformed/non-numeric selections have inline errors while raw text remains accessible.
- SVG charts honor both app themes. Light grid lines on X and Y are on by default with a toggle. A `Lock Y axis` option applies a shared range across plotted series, A-vs-B comparisons, and a workflow's related plots; auto range is computed across all selected series, and typed finite min/max is also supported. Unlocked plots autoscale independently. Display and export show the active locked range.

### PNG export and project artifacts

- Every CSV plot, network results chart, and wave view has `Save as PNG`. Export uses a white/light report palette regardless of app theme, includes title/axis labels/legend/grid/locked Y range, and rasterizes at least 2x the on-screen CSS dimensions with appropriately scaled line widths and readable labels.
- Ask for the artifact name on first save and reuse the chosen name for later saves in the same app session; sanitize it and save within the project at `plots/<name>.png`. Show a link/action to open the saved file and report write errors inline. Define and test collision behavior (prompt before overwrite or choose a unique name; never silently clobber an existing artifact).
- Use one shared renderer/export path for CSV, network, and wave charts so report palette, resolution, naming, and project-bound writes do not drift. The current network and wave SVGs use theme tokens, so export must resolve them to explicit light palette values before serialization/rasterization.
- Add a project-contained binary PNG write route/helper (or equivalent safe mechanism); do not send binary data through the existing UTF-8 `/api/file` route. Reject traversal/out-of-project paths, invalid base64/PNG data, and oversized requests. Keep the implementation dependency-free.

## Proposed file ownership and integration plan

Own one concern per file group; stage integration edits to shared entrypoints in a single coordinated pass. Do not edit these shared files during the current read-only preparation assignment.

| Owner | Proposed files | Responsibility |
|---|---|---|
| CSV/numeric logic | `src/calc/csv.ts`, `test/calc-csv.test.ts`; narrowly extend `src/calc/golden.ts` and its tests only if needed | CSV parsing, summary, limits, selected-column data validation, golden overlay alignment, and pure plot-series construction. Reuse fixed-point conversion and golden comparison semantics. |
| Agent tool | `src/tools/csv.ts`, `test/csv-tools.test.ts`; register in `src/tools/index.ts` and the FPGA agent config in a separate integration change | `csv_summary` and session `csv_plot` arguments/path guards/output limits. |
| Plot contract and workflow engine | `src/shared/api.ts`, `src/types.ts`, `src/session.ts`, `src/workflow.ts`, `src/engine.ts`, workflow tests | Add the structured chart payload to tool/session events and step results; add and validate a dedicated CSV plot special workflow step with project-contained inputs. Keep the SVG renderer out of engine code. |
| CSV UI | `web/src/work/CsvView.tsx`, `web/src/work/csv-view.ts`, related tests/CSS; narrowly mount in `WorkScreen.tsx` and editor header | Table/Plot toggle, CSV table, shared plot card controls, session result card, and workflow-step card. Keep active editor/file-opening behavior intact. |
| Shared chart export | `web/src/work/PlotChart.tsx`, `web/src/work/plot-export.ts`, `web/src/work/plot-export.test.ts`, `web/src/work/plot.css`; integrate `NetResultCard.tsx` and waveform view | Reusable SVG chart rendering, theme-neutral chart data, light report export at 2x+, grid and shared Y axis, name-once UI state. Keep existing network and wave measurement/interaction behavior. |
| PNG project write | `src/server/files.ts` or a focused `src/server/plot-export.ts`, `src/server/http.ts`, server tests; web API helper | Validated binary artifact write under project `plots/`, request size/type limits, and safe error responses. Existing text file route remains text-only. |

Integration order: (1) pure CSV and plot-data functions/tests; (2) tool + structured session/workflow contract and engine tests; (3) common SVG chart model/renderer; (4) CSV view/cards; (5) secure PNG writer and export UI; (6) migrate network/wave SVGs to common export; (7) typecheck/build, interaction checks in light and dark themes, and artifact preview verification. Avoid parallel edits to shared files and `WorkScreen.tsx` during UI integration.

## Required test coverage

- CSV summary: min/max/mean/RMS known values; selected columns; quoted commas or a deliberate explicit rejection; blank/non-numeric/non-finite cells; duplicate headers; limits including no-crossing and first-row cap; output bounded to 20 lines on a large fixture.
- Golden: absolute and LSB tolerance; row matching and keyed reordering; blank values, duplicate/missing keys, missing columns, and first mismatch report.
- Plot data: line, step, XY with an explicit X; empty/single-row input; non-monotonic X; golden alignment; invalid series; Q conversion preserves source/converted distinction; shared auto and typed Y range.
- Tool/workflow: project path traversal refusal, argument validation, short tool response, successful payload through a session event and workflow step, cancellation/error behavior, saved-run workflow reload compatibility.
- CSV view: `.csv` opens raw text; Table/Plot toggles; malformed CSV and empty/nonnumeric columns show an error without losing raw access.
- PNG: exports from CSV/network/wave in both app themes have white background and no unresolved CSS variables, pixel dimensions are at least 2x, title/labels/legend/grid/range are present, output is a valid PNG, project path traversal and oversized/malformed writes fail, and collision handling is explicit.

## Constraints and unresolved integration details

- No new packages. Prefer native SVG serialization and browser canvas PNG encoding; verify fonts and SVG CSS are resolved before rasterizing.
- The network SVG currently has fixed 520×170 dimensions and CSS-variable colors; the wave view has a separate renderer. Both need migration or shared data-to-SVG support to meet the all-plots export criterion.
- Existing `compareCsv` and `convertCsvColumn` split on commas and do not implement quoted-field CSV parsing. Decide whether item 9 adds robust parsing or explicitly rejects quoted fields; do not silently parse quoted data incorrectly.
- Workflows currently represent `StepRun` output primarily as short text and `SpecialStep` is a `judge | raw` union. The CSV workflow step needs a typed serializable payload and UI path; do not encode the chart as a large SVG string in step text/events.
- Existing `/api/file` accepts UTF-8 text only. A binary PNG route must reuse `filePath`/project checks and must not broaden file access.
- A multi-plot workflow needs a clear definition of which plots share a locked Y range (all plots in the same run vs. an explicit group); default to the full workflow run and expose the same chosen range on each export unless user settings provide another grouping.
