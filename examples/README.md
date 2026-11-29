# Examples

Examples are task-specific add-ons; deleting a folder here never breaks the app.

## Run workflows from code
Run these examples from the repository root with dependencies already installed.
Configure the `local` model server in `config.json` or `config.local.json`.
Start that model server before running an agent step.
Use a project folder containing `spec.md` and any input design files.
The FPGA workflow also needs the configured Verilog tools on your path.
Run the shipped workflow with:
`npx tsx examples/run-workflow.ts /absolute/project "Build the block in spec.md."`
Run the workflow built in code with:
`npx tsx examples/custom-workflow.ts /absolute/project`
Both scripts print state changes and return a nonzero exit code on failure.
Import `runWorkflow` and the `Workflow` type from `src/index.ts` for your own scripts.

## Restore a deleted example or workflow

Run these PowerShell commands from the Agent Bench repository root. To recover a tracked example file deleted locally, give Git its exact path:

```powershell
git checkout -- examples/zcu208/zcu208-update.json
```

If you deleted the whole folder, use `git checkout -- examples/zcu208` (or `git checkout -- examples/pyrpl`, `git checkout -- examples/network`, or `git checkout -- examples/workflows`). This replaces local edits to tracked files in that folder. For a committed deletion, use `git checkout <commit-containing-the-file> -- <path>`.

The ZCU208 and PyRPL folders hold templates. To add the read-only code review sample to a repository-run app, copy its JSON into `workflows/`:

```powershell
Copy-Item examples/workflows/code-review.json workflows/
```

It becomes available after reload and runs only when selected and started by the user. To add the ASG/scope sample, copy the workflow to the list the server reads and the skill to the FPGA agent:

```powershell
Copy-Item examples/zcu208/zcu208-asg-scope.json workflows/
Copy-Item examples/zcu208/zcu208-asg-scope.md agents/fpga/skills/
```

Reload the app and select **Workflows → ZCU208 ASG and scope update**. For the base design, copy `zcu208-update.json` and `zcu208-base-design.md` to the same destinations. For PyRPL, use `examples/pyrpl/pyrpl-change.json` and `examples/pyrpl/pyrpl-fpga.md`.

**Delete workflow** removes the writable `workflows/<id>.json`. For a copied sample, repeat the workflow copy above. For a tracked workflow such as `bd-update`, run `git checkout -- workflows/bd-update.json`. A custom workflow needs a saved copy or a commit containing its JSON. In the packaged app the writable workflows folder is under the app's user-data directory. A bundled workflow with the same ID becomes visible again on reload. The optional eval plug-in also supplies workflows directly from `examples/eval/workflows/`.

Under **Agents → FPGA → Skills**, the checkbox changes the agent's enabled skills in `agent.json`. Checking it again enables the skill for ordinary sessions. A workflow can preload a skill by name whenever its Markdown file exists in the selected agent's `skills/` folder. If that file was deleted on disk, repeat the skill copy above. **Delete agent** removes the writable agent directory, including its skills.
