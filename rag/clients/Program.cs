// Minimal MCP stdio client for the standalone RAG server.
// Usage: dotnet run -- PYTHON SERVER_SCRIPT DATABASE QUESTION
using ModelContextProtocol.Client;
using ModelContextProtocol.Protocol;

if (args.Length != 4)
{
    Console.Error.WriteLine("usage: dotnet run -- PYTHON SERVER_SCRIPT DATABASE QUESTION");
    return 2;
}

var pythonExecutable = args[0];
var serverScriptPath = args[1];
var databasePath = args[2];
var question = args[3];

var transport = new StdioClientTransport(new StdioClientTransportOptions
{
    Name = "standalone-rag",
    Command = pythonExecutable,
    Arguments = ["-X", "utf8", serverScriptPath, "--db", databasePath],
});

try
{
    await using var client = await McpClient.CreateAsync(transport);

    var result = await client.CallToolAsync(
        "rag_search",
        arguments: new Dictionary<string, object?> { ["question"] = question });

    var text = string.Join("\n", result.Content.OfType<TextContentBlock>().Select(block => block.Text));

    if (result.IsError == true)
    {
        Console.Error.WriteLine(text.Length > 0 ? text : "rag_search returned an error");
        return 1;
    }

    Console.WriteLine(text);
    return 0;
}
catch (Exception error)
{
    Console.Error.WriteLine(error);
    return 1;
}
