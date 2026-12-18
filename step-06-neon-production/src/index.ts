import { AsyncLocalStorage } from "node:async_hooks";
import { requireMcpAuth } from "@better-auth/mcp";
import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";
import {
	createAuth,
	ensurePersonalOrganization,
	listCompanyMembers,
	listUserOrganizations,
	normalizeBaseUrl,
	resolveOrgMembership,
} from "./auth.ts";
import { resolveDbConnectionString } from "./db.ts";
import { renderConsentPage, renderLoginPage } from "./pages.ts";
import { registerSalesTools } from "./sales-tools.ts";

interface CallerContext {
	userId: string;
	orgId: string;
	role: string;
}

interface RequestScope {
	caller: CallerContext;
	db: D1Database;
	databaseUrl?: string;
}

const requestScopeStorage = new AsyncLocalStorage<RequestScope>();

function getRequestScope(): RequestScope {
	const scope = requestScopeStorage.getStore();
	if (!scope) {
		throw new Error("Missing authenticated request scope.");
	}
	return scope;
}

const CompanyMemberSchema = z.object({
	userId: z.string(),
	name: z.string(),
	email: z.string(),
	role: z.string(),
	joinedAt: z.string(),
});

const ListCompanyMembersInputSchema = z.object({});

const ListCompanyMembersOutputSchema = z.object({
	orgId: z.string(),
	members: z.array(CompanyMemberSchema),
});

function toolError(message: string) {
	return {
		isError: true as const,
		content: [{ type: "text" as const, text: message }],
	};
}

function isCompanyAdmin(role: string): boolean {
	return role === "admin" || role === "owner";
}

/** Build a fresh stateless McpServer scoped to the authenticated caller on each request. */
function createServer(): McpServer {
	const { caller, db, databaseUrl } = getRequestScope();

	const server = new McpServer({
		name: "learn-mcp-step-06",
		version: "1.0.0",
	});

	registerSalesTools(server, () => ({
		orgId: caller.orgId,
		databaseUrl,
	}));

	server.registerTool(
		"list_company_members",
		{
			title: "List Company Members",
			description:
				"Admin-only tool: list all members and their roles in your current Stockroom company workspace. Returns a 403 error if called by a non-admin member.",
			inputSchema: ListCompanyMembersInputSchema,
			outputSchema: ListCompanyMembersOutputSchema,
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
		},
		async () => {
			if (!isCompanyAdmin(caller.role)) {
				return toolError(
					`Forbidden (403): Only company admins can list company members. Your current role is '${caller.role}'.`,
				);
			}

			const members = await listCompanyMembers(db, caller.orgId);
			const text =
				members.length === 0
					? `No members found for company ${caller.orgId}.`
					: [
							`Company ${caller.orgId} members (${members.length}):`,
							...members.map((m) => `- ${m.name} <${m.email}> — role: ${m.role}`),
						].join("\n");

			return {
				content: [{ type: "text", text }],
				structuredContent: {
					orgId: caller.orgId,
					members,
				},
			};
		},
	);

	return server;
}

const mcpHandler = createMcpHandler(() => createServer(), {
	route: "/mcp",
	onerror: (error) => {
		const message = error instanceof Error ? error.message : String(error);
		if (message.includes("Cannot perform I/O on behalf of a different request")) {
			return;
		}
		console.error("MCP handler error:", error);
	},
});

function withPublicCors(response: Response): Response {
	const headers = new Headers(response.headers);
	headers.set("Access-Control-Allow-Origin", "*");
	headers.set("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
	headers.set(
		"Access-Control-Allow-Headers",
		"Authorization, Content-Type, Accept, MCP-Protocol-Version, MCP-Method",
	);
	headers.set("Access-Control-Expose-Headers", "WWW-Authenticate, MCP-Protocol-Version");
	return new Response(response.body, {
		status: response.status,
		statusText: response.statusText,
		headers,
	});
}

export default {
	async fetch(request: Request, localEnv: Env, ctx: ExecutionContext): Promise<Response> {
		const url = new URL(request.url);
		const baseURL = normalizeBaseUrl(localEnv.BETTER_AUTH_URL?.trim() || url.origin);
		const mcpResourceUrl = `${baseURL}/mcp`;

		if (
			request.method === "OPTIONS" &&
			(url.pathname === "/mcp" || url.pathname.startsWith("/.well-known/"))
		) {
			return withPublicCors(new Response(null, { status: 204 }));
		}

		if (url.pathname === "/" && request.method === "GET") {
			return Response.json({
				name: "learn-mcp-step-06",
				status: "ok",
				mcpEndpoint: "/mcp",
				authBase: "/api/auth",
				databaseBinding: localEnv.HYPERDRIVE ? "hyperdrive" : "direct",
			});
		}

		if (url.pathname === "/login" && request.method === "GET") {
			return renderLoginPage();
		}

		const auth = createAuth(localEnv, url.origin);

		if (url.pathname === "/consent" && request.method === "GET") {
			const sessionResult = await auth.api.getSession({ headers: request.headers });
			if (!sessionResult?.user) {
				return Response.redirect(`${baseURL}/login${url.search}`, 302);
			}
			const fallbackOrgId = await ensurePersonalOrganization(localEnv.DB, {
				id: sessionResult.user.id,
				name: sessionResult.user.name,
				email: sessionResult.user.email,
			});
			const organizations = await listUserOrganizations(localEnv.DB, sessionResult.user.id);
			const activeOrgId =
				((sessionResult.session as Record<string, unknown>).activeOrganizationId as
					| string
					| undefined) ?? fallbackOrgId;
			const scopeParam = url.searchParams.get("scope") ?? "sales:read";
			const clientName = url.searchParams.get("client_id") ?? "MCP Client";
			return renderConsentPage({
				userEmail: sessionResult.user.email,
				clientName,
				scopes: scopeParam.split(/\s+/).filter(Boolean),
				organizations,
				activeOrganizationId: activeOrgId,
			});
		}

		if (url.pathname.startsWith("/.well-known/")) {
			const res = await auth.handler(request);
			return withPublicCors(res);
		}

		if (url.pathname.startsWith("/api/auth/")) {
			return auth.handler(request);
		}

		if (url.pathname === "/mcp") {
			const protectedHandler = requireMcpAuth(
				auth,
				async (authedRequest, claims) => {
					const userId = typeof claims.sub === "string" ? claims.sub : "";
					const tokenOrgId = typeof claims.orgId === "string" ? claims.orgId : null;
					if (!userId || !tokenOrgId) {
						return withPublicCors(
							Response.json(
								{
									jsonrpc: "2.0",
									error: {
										code: -32001,
										message: "Forbidden: token is missing required user or company claims.",
									},
									id: null,
								},
								{ status: 403 },
							),
						);
					}

					// Re-check company membership and current role in D1 on every request.
					const membership = await resolveOrgMembership(localEnv.DB, userId, tokenOrgId);
					if (!membership) {
						return withPublicCors(
							Response.json(
								{
									jsonrpc: "2.0",
									error: {
										code: -32001,
										message: "Forbidden: user is no longer an active member of this company.",
									},
									id: null,
								},
								{ status: 403 },
							),
						);
					}

					const response = await requestScopeStorage.run(
						{
							caller: {
								userId,
								orgId: membership.orgId,
								role: membership.role,
							},
							db: localEnv.DB,
							databaseUrl: resolveDbConnectionString(localEnv),
						},
						() => mcpHandler(authedRequest, localEnv, ctx),
					);
					return withPublicCors(response);
				},
				{
					resource: mcpResourceUrl,
				},
			);

			return protectedHandler(request);
		}

		return new Response("Not found", { status: 404 });
	},
} satisfies ExportedHandler<Env>;
