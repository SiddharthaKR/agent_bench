// Minimal MCP stdio client for the standalone RAG server.
// Usage: node clients/search.mts PYTHON SERVER_SCRIPT DATABASE QUESTION
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const args = process.argv.slice(2);
if (args.length !== 4) {
  console.error("usage: node clients/search.mts PYTHON SERVER_SCRIPT DATABASE QUESTION");
  process.exit(2);
}
const [pythonExecutable, serverScriptPath, databasePath, question] = args;

const transport = new StdioClientTransport({
  command: pythonExecutable,
  args: ["-X", "utf8", serverScriptPath, "--db", databasePath],
  stderr: "inherit",
});
const client = new Client({ name: "rag-search-client", version: "1.0.0" });

let exitCode = 0;
try {
  await client.connect(transport);
  const result = await client.callTool({ name: "rag_search", arguments: { question } });
  const content = (result.content ?? []) as Array<{ type: string; text?: string }>;
  const text = content
    .filter((block) => block.type === "text")
    .map((block) => block.text ?? "")
    .join("\n");
  if (result.isError) {
    console.error(text || "rag_search returned an error");
    exitCode = 1;
  } else {
    console.log(text);
  }
} catch (error) {
  console.error(error);
  exitCode = 1;
} finally {
  try {
    await client.close();
  } catch (error) {
    console.error(error);
    exitCode = exitCode || 1;
  }
}
process.exitCode = exitCode;
