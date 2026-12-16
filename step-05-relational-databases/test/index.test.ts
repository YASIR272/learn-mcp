import { env, exports } from "cloudflare:workers";
import { beforeAll, expect, it } from "vite-plus/test";
import sql001 from "../db/migrations/001_staging_flat_sales.sql?raw";
import sql002 from "../db/migrations/002_1nf_atomic_lines.sql?raw";
import sql003 from "../db/migrations/003_2nf_entities.sql?raw";
import sql004 from "../db/migrations/004_3nf_categories_and_constraints.sql?raw";
import authMigrationSql from "../migrations/0001_better_auth_init.sql?raw";
import { createCimdFetcher } from "../src/cimd.ts";
import { applyMigrations, seedCompanyFromDemo, withPgClient } from "../src/db.ts";

interface JsonRpcResponse {
	jsonrpc: string;
	id: number;
	result?: {
		tools?: Array<{ name: string }>;
		content?: Array<{ type: string; text?: string }>;
		structuredContent?: Record<string, unknown>;
		isError?: boolean;
	};
	error?: { code: number; message: string };
}

function getTestDatabaseUrl(): string {
	const url = (env.TEST_DATABASE_URL ?? env.DATABASE_URL ?? "").trim();
	if (!url || url.includes("USER:PASSWORD@HOST")) {
		throw new Error(
			"Step 05 tests require a real Postgres/Neon test database. Set TEST_DATABASE_URL (or DATABASE_URL) in .dev.vars.",
		);
	}
	return url;
}

function toBase64Url(bytes: Uint8Array): string {
	let binary = "";
	for (const byte of bytes) {
		binary += String.fromCharCode(byte);
	}
	return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

async function createPkcePair(): Promise<{ verifier: string; challenge: string }> {
	const bytes = new Uint8Array(32);
	crypto.getRandomValues(bytes);
	const verifier = toBase64Url(bytes);
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
	const challenge = toBase64Url(new Uint8Array(digest));
	return { verifier, challenge };
}

function extractCookies(response: Response): string {
	const setCookies = response.headers.getSetCookie?.() ?? [];
	if (setCookies.length > 0) {
		return setCookies.map((c) => c.split(";")[0]).join("; ");
	}
	const single = response.headers.get("set-cookie");
	return single ? single.split(";")[0] : "";
}

async function postMcp(
	body: Record<string, unknown>,
	accessToken?: string,
): Promise<{ status: number; headers: Headers; json: JsonRpcResponse }> {
	const headers: Record<string, string> = {
		host: "localhost",
		"content-type": "application/json",
		accept: "application/json, text/event-stream",
	};
	if (accessToken) {
		headers.authorization = `Bearer ${accessToken}`;
	}
	const response = await exports.default.fetch("http://localhost/mcp", {
		method: "POST",
		headers,
		body: JSON.stringify(body),
	});
	const text = await response.text();
	const trimmed = text.trim();
	let json: JsonRpcResponse;
	if (trimmed.startsWith("{")) {
		json = JSON.parse(trimmed) as JsonRpcResponse;
	} else {
		const dataLine = trimmed
			.split("\n")
			.map((l) => l.trim())
			.find((l) => l.startsWith("data:"));
		if (!dataLine) {
			throw new Error(`Unexpected MCP response (${response.status}): ${text}`);
		}
		json = JSON.parse(dataLine.slice("data:".length).trim()) as JsonRpcResponse;
	}
	return { status: response.status, headers: response.headers, json };
}

async function exchangeCodeForUserSession(params: {
	clientId: string;
	redirectUri: string;
	cookie: string;
	userId: string;
	orgId: string;
}): Promise<{ token: string; userId: string; orgId: string }> {
	const { verifier, challenge } = await createPkcePair();
	const state = crypto.randomUUID();
	const authUrl = new URL("http://localhost/api/auth/oauth2/authorize");
	authUrl.searchParams.set("response_type", "code");
	authUrl.searchParams.set("client_id", params.clientId);
	authUrl.searchParams.set("redirect_uri", params.redirectUri);
	authUrl.searchParams.set("scope", "openid profile email offline_access sales:read");
	authUrl.searchParams.set("state", state);
	authUrl.searchParams.set("code_challenge", challenge);
	authUrl.searchParams.set("code_challenge_method", "S256");
	authUrl.searchParams.set("resource", "http://localhost/mcp");

	const authRes = await exports.default.fetch(authUrl.toString(), {
		method: "GET",
		headers: { cookie: params.cookie },
		redirect: "manual",
	});
	expect(authRes.status).toBe(302);
	const location1 = authRes.headers.get("location") ?? "";
	let callbackLocation = "";

	if (location1.startsWith("/consent") || location1.includes("/consent?")) {
		const consentUrl = new URL(location1, "http://localhost");
		const oauthQuery = consentUrl.search.slice(1);
		const consentRes = await exports.default.fetch("http://localhost/api/auth/oauth2/consent", {
			method: "POST",
			headers: {
				origin: "http://localhost",
				"content-type": "application/json",
				cookie: params.cookie,
			},
			body: JSON.stringify({
				accept: true,
				oauth_query: oauthQuery,
			}),
		});
		expect(consentRes.status).toBe(200);
		const consentJson = (await consentRes.json()) as { url: string };
		callbackLocation = consentJson.url;
	} else {
		callbackLocation = location1;
	}

	const callbackUrl = new URL(callbackLocation);
	const code = callbackUrl.searchParams.get("code");
	expect(code).toBeTruthy();

	const tokenBody = new URLSearchParams({
		grant_type: "authorization_code",
		client_id: params.clientId,
		code: code!,
		redirect_uri: params.redirectUri,
		code_verifier: verifier,
		resource: "http://localhost/mcp",
	});

	const tokenRes = await exports.default.fetch("http://localhost/api/auth/oauth2/token", {
		method: "POST",
		headers: { "content-type": "application/x-www-form-urlencoded" },
		body: tokenBody.toString(),
	});
	expect(tokenRes.status).toBe(200);
	const tokenJson = (await tokenRes.json()) as { access_token: string };
	expect(tokenJson.access_token).toBeTruthy();

	return { token: tokenJson.access_token, userId: params.userId, orgId: params.orgId };
}

async function obtainAccessTokenForNewUser(params: {
	name: string;
	email: string;
	password: string;
}): Promise<{ token: string; userId: string; orgId: string }> {
	const redirectUri = "http://127.0.0.1:49152/callback";
	const regRes = await exports.default.fetch("http://localhost/api/auth/oauth2/register", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({
			client_name: "Test MCP Client",
			application_type: "native",
			redirect_uris: [redirectUri],
			token_endpoint_auth_method: "none",
			grant_types: ["authorization_code", "refresh_token"],
			response_types: ["code"],
		}),
	});
	expect(regRes.status).toBe(201);
	const client = (await regRes.json()) as { client_id: string };

	const signUpRes = await exports.default.fetch("http://localhost/api/auth/sign-up/email", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({
			name: params.name,
			email: params.email,
			password: params.password,
		}),
	});
	expect(signUpRes.status).toBe(200);
	const signUpData = (await signUpRes.json()) as { user: { id: string } };
	const cookie = extractCookies(signUpRes);
	expect(cookie.length).toBeGreaterThan(0);

	const memberRow = await env.DB.prepare(
		`SELECT "organizationId" FROM "member" WHERE "userId" = ? LIMIT 1`,
	)
		.bind(signUpData.user.id)
		.first<{ organizationId: string }>();
	expect(memberRow?.organizationId).toBeTruthy();

	return await exchangeCodeForUserSession({
		clientId: client.client_id,
		redirectUri,
		cookie,
		userId: signUpData.user.id,
		orgId: memberRow!.organizationId,
	});
}

beforeAll(async () => {
	const statements = authMigrationSql
		.split(/;\s*\n/)
		.map((s) => s.trim())
		.filter(Boolean);
	for (const stmt of statements) {
		await env.DB.prepare(stmt).run();
	}

	const dbUrl = getTestDatabaseUrl();
	await withPgClient(dbUrl, async (client) => {
		await applyMigrations(client, [
			{ filename: "001_staging_flat_sales.sql", sql: sql001 },
			{ filename: "002_1nf_atomic_lines.sql", sql: sql002 },
			{ filename: "003_2nf_entities.sql", sql: sql003 },
			{ filename: "004_3nf_categories_and_constraints.sql", sql: sql004 },
		]);
	});
});

it("rejects unauthenticated /mcp with 401 WWW-Authenticate and serves OAuth discovery metadata", async () => {
	const unauth = await postMcp({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} });
	expect(unauth.status).toBe(401);
	const wwwAuth = unauth.headers.get("www-authenticate") ?? "";
	expect(wwwAuth.toLowerCase()).toContain("bearer");
	expect(wwwAuth).toContain("resource_metadata");

	const prmRes = await exports.default.fetch(
		"http://localhost/.well-known/oauth-protected-resource/mcp",
	);
	expect(prmRes.status).toBe(200);
	const prm = (await prmRes.json()) as { resource: string; authorization_servers: string[] };
	expect(prm.resource).toBe("http://localhost/mcp");
	expect(prm.authorization_servers[0]).toBe("http://localhost/api/auth");
});

it("runs describe_schema, all 10 business questions, compare_designs, and isolates companies in Neon Postgres", async () => {
	const alice = await obtainAccessTokenForNewUser({
		name: "Alice Admin",
		email: "alice-step05@stockroom.test",
		password: "Password123!",
	});
	const bob = await obtainAccessTokenForNewUser({
		name: "Bob Other",
		email: "bob-step05@otherco.test",
		password: "Password123!",
	});

	// Seed demo data into Alice's company ONLY (Bob stays unseeded).
	const dbUrl = getTestDatabaseUrl();
	await withPgClient(dbUrl, async (client) => {
		await seedCompanyFromDemo(client, alice.orgId);
	});

	// 1. Verify tools/list exposes the 3 read-only sales tools + list_company_members (no KV notes tools).
	const toolsRes = await postMcp(
		{ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
		alice.token,
	);
	const toolNames = (toolsRes.json.result?.tools ?? []).map((t) => t.name);
	expect(toolNames).toContain("describe_schema");
	expect(toolNames).toContain("answer_business_question");
	expect(toolNames).toContain("compare_designs");
	expect(toolNames).not.toContain("list_notes");

	// 2. describe_schema returns the 5 normalized 3NF tables with org_id in PKs.
	const schemaRes = await postMcp(
		{
			jsonrpc: "2.0",
			id: 3,
			method: "tools/call",
			params: { name: "describe_schema", arguments: { includeStaging: true } },
		},
		alice.token,
	);
	expect(schemaRes.json.result?.isError).not.toBe(true);
	const tables = schemaRes.json.result?.structuredContent?.tables as Array<{
		schema: string;
		table: string;
		primaryKey: string[];
	}>;
	const publicTables = tables.filter((t) => t.schema === "public").map((t) => t.table);
	expect(publicTables.sort()).toEqual([
		"categories",
		"customers",
		"order_items",
		"orders",
		"products",
	]);
	for (const t of tables.filter((x) => x.schema === "public")) {
		expect(t.primaryKey[0]).toBe("org_id");
	}

	// 3. Test all 10 named business questions for Alice.
	const questions = [
		"monthly_revenue",
		"top_products",
		"best_customers",
		"revenue_by_category",
		"revenue_by_city",
		"order_status_breakdown",
		"average_order_value",
		"repeat_customers",
		"products_never_ordered",
		"recent_orders",
	] as const;

	for (let i = 0; i < questions.length; i++) {
		const q = questions[i];
		const res = await postMcp(
			{
				jsonrpc: "2.0",
				id: 10 + i,
				method: "tools/call",
				params: { name: "answer_business_question", arguments: { question: q, limit: 15 } },
			},
			alice.token,
		);
		expect(res.json.result?.isError).not.toBe(true);
		expect(res.json.result?.structuredContent?.hasCompanyData).toBe(true);
		const rows = res.json.result?.structuredContent?.rows as Array<Record<string, unknown>>;
		expect(rows.length).toBeGreaterThan(0);

		if (q === "products_never_ordered") {
			expect(rows.some((r) => r.productName === "Green Tea 1kg")).toBe(true);
		}
		if (q === "monthly_revenue") {
			// Feb 2026: ORD-1003 (42*2 + 16.50*2 = 117) + ORD-1004 (19*8 = 152) = 269
			const feb = rows.find((r) => r.month === "2026-02");
			expect(feb?.revenue).toBe(269);
		}
	}

	// 4. Bob sees 0 rows in his own company (strict org_id scoping).
	const bobRes = await postMcp(
		{
			jsonrpc: "2.0",
			id: 30,
			method: "tools/call",
			params: {
				name: "answer_business_question",
				arguments: { question: "best_customers", limit: 10 },
			},
		},
		bob.token,
	);
	expect(bobRes.json.result?.isError).not.toBe(true);
	expect(bobRes.json.result?.structuredContent?.hasCompanyData).toBe(false);
	expect(bobRes.json.result?.structuredContent?.rows).toEqual([]);

	// 5. compare_designs explains the Karachi Foods update anomaly.
	const cmpRes = await postMcp(
		{
			jsonrpc: "2.0",
			id: 31,
			method: "tools/call",
			params: { name: "compare_designs", arguments: { comparison: "customer_cities" } },
		},
		alice.token,
	);
	expect(cmpRes.json.result?.isError).not.toBe(true);
	const flatRows = cmpRes.json.result?.structuredContent?.flatDesignResult as Array<{
		customerName: string;
		distinctCityCount: number;
	}>;
	const karachiRow = flatRows.find((r) => r.customerName === "Karachi Foods");
	expect(karachiRow?.distinctCityCount).toBe(2);

	// 6. Database constraints enforce CHECK (quantity > 0) and composite FK (org_id, product_id).
	await withPgClient(dbUrl, async (client) => {
		await expect(
			client.query(
				`INSERT INTO order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
				 VALUES ($1, 'ORD-1001', 99, 'prod_basmati_rice_25kg', -3, 42.00)`,
				[alice.orgId],
			),
		).rejects.toThrow(/check|quantity/i);

		await expect(
			client.query(
				`INSERT INTO order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
				 VALUES ($1, 'ORD-1001', 98, 'prod_not_in_alice_org', 1, 10.00)`,
				[alice.orgId],
			),
		).rejects.toThrow(/foreign key/i);
	});
});

it("refuses HTTP redirects in CIMD fetcher and allows 304 Not Modified", async () => {
	for (const status of [301, 302, 303, 307, 308]) {
		const fetcher = createCimdFetcher(
			async () => new Response(null, { status, headers: { location: "https://evil.example/x" } }),
		);
		await expect(fetcher("https://chatgpt.com/oauth/client.json")).rejects.toThrow(/redirect/i);
	}

	const notModifiedFetcher = createCimdFetcher(
		async () => new Response(null, { status: 304, headers: { etag: '"v1"' } }),
	);
	const res304 = await notModifiedFetcher("https://chatgpt.com/oauth/client.json", {
		headers: { "If-None-Match": '"v1"' },
	});
	expect(res304.status).toBe(304);
});
