# Read-only code review workflow

`code-review.json` is a portable, one-step example. The General agent reviews the requested project area, then rereads and checks each candidate finding before it reports. It uses only `read_file` and `repo_map`; it does not use the terminal or edit files.

The app does not load this folder automatically. To try it, explicitly copy the file into the writable workflows folder:

```powershell
Copy-Item examples/workflows/code-review.json workflows/
```

Reload the app, select **Read-only code review** on Workflows, set the scope and concern, then press **Run workflow** when you want the review to start. Copying the example does not run it on its own.

To restore a deleted copy, repeat the `Copy-Item` command. To restore the tracked example, see [the examples restore guide](../README.md#restore-a-deleted-example-or-workflow).
