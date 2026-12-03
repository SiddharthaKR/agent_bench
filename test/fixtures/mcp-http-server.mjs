import { createServer } from "node:http";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

function createMcpServer() {
	const server = new Server({ name: "parts-fixture", version: "1" }, { capabilities: { tools: {} } });
	server.setRequestHandler(ListToolsRequestSchema, async () => ({
		tools: [{
			name: "lookup_part",
			description: "Look up part stock.",
			inputSchema: {
				type: "object",
				properties: { part: { type: "string", description: "Part number" } },
				required: ["part"],
			},
		}],
	}));
	server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
		if (params.name !== "lookup_part") {
			return { isError: true, content: [{ type: "text", text: `Unknown tool: ${params.name}` }] };
		}
		const part = String(params.arguments?.part ?? "");
		const text = part === "PX-4471" ? "PX-4471: 16-bit FIFO, depth 512, stock 37" : `Unknown part: ${part}`;
		return { content: [{ type: "text", text }] };
	});
	return server;
}

export async function start() {
	const seenAuth = [];
	const httpServer = createServer(async (req, res) => {
		seenAuth.push(req.headers.authorization);
		const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
		const mcp = createMcpServer();
		res.on("close", () => {
			void transport.close();
			void mcp.close();
		});
		await mcp.connect(transport);
		await transport.handleRequest(req, res);
	});
	await new Promise((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
	const addr = httpServer.address();
	return {
		url: `http://127.0.0.1:${addr.port}/mcp`,
		seenAuth,
		async close() {
			await new Promise((resolve) => {
				httpServer.close(() => resolve());
				httpServer.closeAllConnections();
			});
		},
	};
}
