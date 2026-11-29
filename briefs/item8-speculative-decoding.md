# Brief: item 8 — speculative decoding when compatible

Read `briefs/common.md` and item 8 in `docs/plan-big-models.md` first. This brief covers item 8 only. Implement after the current higher priority smoke fixes. TDD, no new packages, and do not change unrelated shared UI or workflow behavior. Keep the feature off by default.

## Goal and acceptance criteria

1. **Per-server draft model:** allow a server entry to set `draftModel`, alongside the existing `baseUrl`, `model`, request limits and `extra` fields. Preserve it through config loading/merging. Expose it to the client only as needed for a suggestion; do not expose API keys.
2. **Opt-in compatibility check:** add the Harness setting “Speculative decoding when compatible”, default `false`. When off, never probe and never send `draft_model`. When on, only probe LM Studio servers with a configured `draftModel`; do not probe other server types or calls with no draft configured.
3. **Probe and cache:** once per server/model pair, check that the draft model is listed by that server and that a tiny chat request using `draft_model` succeeds. Cache the result until app restart or the relevant server/model/draftModel configuration changes. A refusal, unavailable model, or network error must classify the pair as incompatible; never fail a real run because the probe failed.
4. **Runtime behavior:** send `draft_model` on real chat-completions requests only when the setting is on and the cached/probed pair is compatible. If not compatible, proceed normally without the field. Write one plain log/status line per pair: `Draft model off: not compatible with <model>`. Do not repeatedly log the same cached result.
5. **User visibility:** show “draft on” beside the existing Speed figure while speculative decoding is active. When `draftModel` is unset, detect a small model from the same family listed on that server and show `Suggested draft: <model>` for the user to accept; never configure or activate it automatically. Do not auto-disable when measured speed is lower; the user judges from Speed.
6. **Tests:** injected fake fetch tests for model-list success/failure, probe success/refusal, no probe while off, no probe for unsupported providers or missing draft, cache reuse and invalidation, runtime request field presence only when compatible, graceful fallback on probe errors, and suggestion acceptance without automatic assignment. Settings parse/load tests prove off remains the default.

## File ownership proposal

- `src/model.ts` — add `draftModel` to `ServerConfig`; keep request construction and the conditional `draft_model` field centralized here. Add a small compatibility-probe helper here or in a new `src/speculative.ts` (prefer new module if cache/probe logic would clutter stream handling).
- `src/config.ts`, `src/shared/api.ts`, `src/engine.ts` — preserve server `draftModel` through shared/local merges and expose safe model metadata for settings/suggestions. Keep credentials private.
- `web/src/settings.tsx` — add the local-storage Harness switch, default off; cover parsing and default behavior in `web/src/settings.test.ts`.
- `src/session.ts`, `web/src/work/WorkScreen.tsx` — pass the opt-in setting into session/model creation and display the active `draft on` state beside the existing Speed cell. Prefer a small request/status event or safe session metadata; do not infer active state from token speed.
- `src/server/http.ts` — validate any new request field and expose the server model list/status only through a narrow route if needed. Do not make probes from the browser.
- `test/speculative.test.ts` (or tests beside the extracted module), `test/model.test.ts`, `test/config.test.ts`, `web/src/settings.test.ts`, `web/src/work/figures.test.ts` — cover pure decisions, fake server responses, config propagation, opt-in request behavior, and UI indicator.
- `docs/HOWTO.md` or the relevant model-server setup section — document LM Studio-only behavior, `draftModel`, opt-in default, suggestion acceptance, and compatibility fallback.

## Implementation notes

- The current stream builder in `src/model.ts` constructs every `/chat/completions` body and already merges server `extra`; keep speculative decoding as an explicit conditional field rather than relying on arbitrary `extra` configuration.
- `ServerConfig` currently flows into `makeModel` and the session stream function; `ServerInfo` in `src/shared/api.ts` is the safe UI-facing server summary. User settings currently live in browser local storage (`ab.settings`) and are sent in `CreateSessionRequest`; follow that pattern for session-level enablement. Workflow requests need the same setting only if workflow agent steps are expected to honor the global switch.
- Detect LM Studio conservatively from the configured endpoint or an explicit server capability. Do not send experimental fields to Ollama or generic OpenAI-compatible endpoints.
- A brief initial probe should use a low token cap and a tiny prompt, consume the response, and use an abort/timeout. Key/token values must not appear in logs.
- A “suggestion” must be a UI action that updates the server's `draftModel` config; it is separate from enabling the feature. If no safe config-edit path exists, surface the suggestion as text and document the manual config edit instead of adding a broad settings editor.

## Later measurement (owner-run)

Build and test locally first. Then on the Mac Studio/LM Studio, compare the same model and task with the switch off and on, recording compatibility, tokens/s and correctness. Keep the switch off by default regardless of the result; do not add automatic speed-based switching.
