import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";

const GreetInputSchema = z.object({
	name: z
		.string()
		.trim()
		.min(1, "Please provide a non-empty name.")
		.max(100, "Name must be 100 characters or fewer.")
		.describe("The name of the person to greet."),
});

const GreetOutputSchema = z.object({
	greeting: z.string(),
	name: z.string(),
});

const GetTimeInputSchema = z.object({
	timezone: z
		.string()
		.trim()
		.min(1)
		.max(80)
		.optional()
		.describe(
			"Optional IANA timezone identifier such as 'Asia/Karachi', 'America/New_York', or 'UTC'. Defaults to 'UTC'.",
		),
});

const GetTimeOutputSchema = z.object({
	timezone: z.string(),
	iso: z.string(),
	formatted: z.string(),
});

/** Build a fresh stateless McpServer instance for a single HTTP request. */
function createServer(): McpServer {
	const server = new McpServer({
		name: "learn-mcp-step-01",
		version: "1.0.0",
	});

	server.registerTool(
		"greet",
		{
			title: "Greet User",
			description:
				"Return a friendly greeting for a person's name. Use this when the user asks to greet or welcome someone.",
			inputSchema: GreetInputSchema,
			outputSchema: GreetOutputSchema,
			annotations: {
				readOnlyHint: true,
				idempotentHint: true,
				openWorldHint: false,
			},
		},
		async ({ name }) => {
			const greeting = `Hello, ${name}! Welcome to Stockroom's MCP assistant.`;
			const structuredContent = { greeting, name };
			return {
				content: [{ type: "text", text: greeting }],
				structuredContent,
			};
		},
	);

	server.registerTool(
		"get_time",
		{
			title: "Get Current Time",
			description:
				"Return the current date and time in an optional IANA timezone (for example 'Asia/Karachi' or 'UTC'). Use this whenever the user asks what time or date it is.",
			inputSchema: GetTimeInputSchema,
			outputSchema: GetTimeOutputSchema,
			annotations: {
				readOnlyHint: true,
				idempotentHint: false,
				openWorldHint: false,
			},
		},
		async ({ timezone }) => {
			const targetTimezone = timezone ?? "UTC";
			const now = new Date();
			try {
				const formatted = new Intl.DateTimeFormat("en-US", {
					timeZone: targetTimezone,
					dateStyle: "full",
					timeStyle: "long",
				}).format(now);
				const structuredContent = {
					timezone: targetTimezone,
					iso: now.toISOString(),
					formatted,
				};
				return {
					content: [{ type: "text", text: `Current time in ${targetTimezone}: ${formatted}` }],
					structuredContent,
				};
			} catch {
				return {
					isError: true,
					content: [
						{
							type: "text",
							text: `Invalid IANA timezone '${targetTimezone}'. Pass a valid IANA identifier such as 'UTC' or 'Asia/Karachi'.`,
						},
					],
				};
			}
		},
	);

	return server;
}

// Create the stateless MCP handler once at module level; each request runs createServer() fresh.
const mcpHandler = createMcpHandler(() => createServer(), {
	route: "/mcp",
});

export default {
	async fetch(request: Request, env: unknown, ctx: ExecutionContext): Promise<Response> {
		const url = new URL(request.url);
		if (url.pathname === "/mcp") {
			return mcpHandler(request, env, ctx);
		}
		if (url.pathname === "/" && request.method === "GET") {
			return Response.json({
				name: "learn-mcp-step-01",
				status: "ok",
				mcpEndpoint: "/mcp",
			});
		}
		return new Response("Not found", { status: 404 });
	},
} satisfies ExportedHandler;
