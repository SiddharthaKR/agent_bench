// A custom tool: the model can call rtl_lint without being given a general shell.
import { Plugin } from "@opencode/plugin"
import { execFile } from "node:child_process"

export default Plugin.define({
  id: "rtl-lint",
  async setup(ctx) {
    await ctx.tool.transform((editor) => {
      editor.add({
        name: "rtl_lint",
        description: "Compile the RTL in rtl/ on its own and return Icarus Verilog errors and warnings.",
        input: { type: "object", properties: {}, additionalProperties: false },
        // Without this, OpenCode 2.x puts plugin tools behind its code-execution tool.
        options: { codemode: false },
        // The command is fixed: nothing the model writes reaches the command line.
        execute: () =>
          new Promise((resolve) => {
            execFile("tclsh", ["check.tcl", "lint"], { cwd: ctx.location.directory, timeout: 60000 },
              (error, stdout, stderr) => resolve({ content: stdout + stderr || String(error) }))
          }),
      })
    })
  },
})
