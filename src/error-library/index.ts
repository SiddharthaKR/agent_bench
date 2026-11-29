/**
 * Error library: known error -> probable cause -> fix, one JSON file per entry in library/errors/.
 *
 * For item 12 (debug advisor): call `queryLibrary({ check, tool, text, symptoms })` to get matching
 * entries with their sources (confirmed only by default), or `libraryHints(obs, context)` for the
 * ready-made hint lines with the provenance wording.
 */
export * from "./types.ts";
export { DEFAULT_LIBRARY_DIR, deleteEntry, getEntry, libraryDir, loadEntries, setStatus, validateEntry, writeEntry } from "./store.ts";
export { compileRuleHint, diagnosticRuleHint, formatHint, libraryHints, lineRuleHint, makeLibraryContext, matchEntries, MAX_HINTS, PROVENANCE, queryLibrary, simRuleHint, type LibraryContext, type QueryOptions } from "./match.ts";
export { confirmEntry, observeCheck, patternFromLine, scrub, storeCloudCandidate, type CheckResult } from "./candidates.ts";
