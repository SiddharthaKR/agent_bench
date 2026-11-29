# Desktop startup recovery, 2026-11-29

The owner reported Electron's network service crashing while loading the app's localhost page (`ERR_FAILED`, errno -2).

Investigation found an abandoned failed launch and an older diagnostic instance. Both a clean temporary profile and the normal profile loaded after the failed processes were closed. The exact network-service crash did not recur during these checks. Starting two processes against the normal profile did reproduce Chromium cache and SQLite lock errors; the app had no single-instance guard.

Changes:

- `desktop/startup.mjs` claims Electron's profile-scoped instance lock. A second launch exits and brings the primary window back.
- Local page loading retries transient ERR_FAILED, ERR_NETWORK_CHANGED and ERR_CONNECTION_REFUSED errors at most three times, with bounded delays. Other errors, including certificate failures, are propagated. Closing the window cancels further retries.
- `desktop/main.mjs` uses those helpers, logs abnormal Electron child-process exits, and exits nonzero after a final startup failure while closing its HTTP server.

Verification:

- Added six regression checks: secondary instance exit, primary-window restore/focus, transient load recovery, retry bound/final error, certificate-error handling, and closing during startup. The new test file was run before implementation and failed because the helper module did not exist; all six passed after implementation.
- Nineteen focused checks passed across startup, launcher, preferences, Icarus discovery and app paths. Main/helper syntax checks passed.
- Launched using the owner's exact `npm run desktop` command. Native screenshot showed the fully rendered app and Connected status. Reload also showed the rendered UI and Connected status.
- Ran `npm run desktop` again: exit code 0 and only one main Agent Bench process remained. Electron can still print a cache warning during the secondary process's early initialization, before its JavaScript lock check, but no second server/window was left running.
- Removed the two disposable workspace profiles created for diagnostics after closing their processes. The normal profile was not reset or deleted. Left the working app open.

The bounded retry handles a transient startup interruption; it does not claim to eliminate every possible Chromium/system-level network-process crash. No dependencies were added and no commit or push was made.
