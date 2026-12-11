import { exports } from "cloudflare:workers";
import { expect, it } from "vite-plus/test";

interface JsonRpcResponse {
	jsonrpc: string;
	id: number;
	result?: {
		tools?: Array<{ name: string; description?: string }>;
		content?: Array<{ type: string; text?: string }>;
		structuredContent?: Record<string, unknown>;
		isError?: boolean;
	};
	error?: { code: number; message: string };
}

async function postMcp(body: Record<string, unknown>): Promise<JsonRpcResponse> {
	const response = await exports.default.fetch("http://localhost/mcp", {
		method: "POST",
		headers: {
			host: "localhost",
			"content-type": "application/json",
			accept: "application/json, text/event-stream",
		},
		body: JSON.stringify(body),
	});
	expect(response.status).toBe(200);
	const text = await response.text();
	// Streamable HTTP may return plain JSON or an SSE frame ("data: {...}").
	const trimmed = text.trim();
	if (trimmed.startsWith("{")) {
		return JSON.parse(trimmed) as JsonRpcResponse;
	}
	const dataLine = trimmed
		.split("\n")
		.map((line) => line.trim())
		.find((line) => line.startsWith("data:"));
	if (!dataLine) {
		throw new Error(`Unexpected MCP response body: ${text}`);
	}
	return JSON.parse(dataLine.slice("data:".length).trim()) as JsonRpcResponse;
}

it("returns service info on GET /", async () => {
	const response = await exports.default.fetch("http://localhost/");
	expect(response.status).toBe(200);
	const body = (await response.json()) as { name: string; status: string; mcpEndpoint: string };
	expect(body).toEqual({
		name: "learn-mcp-step-01",
		status: "ok",
		mcpEndpoint: "/mcp",
	});
});

it("lists greet and get_time tools", async () => {
	const json = await postMcp({
		jsonrpc: "2.0",
		id: 1,
		method: "tools/list",
		params: {},
	});
	const names = json.result?.tools?.map((tool) => tool.name) ?? [];
	expect(names).toContain("greet");
	expect(names).toContain("get_time");
});

it("handles 20 concurrent greet calls without mixing names", async () => {
	const names = Array.from({ length: 20 }, (_, index) => `User-${index + 1}`);

	const responses = await Promise.all(
		names.map((name, index) =>
			postMcp({
				jsonrpc: "2.0",
				id: index + 100,
				method: "tools/call",
				params: {
					name: "greet",
					arguments: { name },
				},
			}),
		),
	);

	responses.forEach((json, index) => {
		const expectedName = names[index];
		expect(json.id).toBe(index + 100);
		expect(json.error).toBeUndefined();
		expect(json.result?.isError).not.toBe(true);
		expect(json.result?.content?.[0]?.text).toContain(expectedName);
		expect(json.result?.structuredContent).toEqual({
			name: expectedName,
			greeting: `Hello, ${expectedName}! Welcome to Stockroom's MCP assistant.`,
		});
	});
});

it("returns current time for a valid timezone and a clear error for an invalid timezone", async () => {
	const valid = await postMcp({
		jsonrpc: "2.0",
		id: 201,
		method: "tools/call",
		params: {
			name: "get_time",
			arguments: { timezone: "Asia/Karachi" },
		},
	});
	expect(valid.result?.isError).not.toBe(true);
	expect(valid.result?.structuredContent?.timezone).toBe("Asia/Karachi");
	expect(valid.result?.content?.[0]?.text).toContain("Asia/Karachi");

	const invalid = await postMcp({
		jsonrpc: "2.0",
		id: 202,
		method: "tools/call",
		params: {
			name: "get_time",
			arguments: { timezone: "Invalid/City" },
		},
	});
	expect(invalid.result?.isError).toBe(true);
	expect(invalid.result?.content?.[0]?.text).toContain("Invalid IANA timezone");
});
