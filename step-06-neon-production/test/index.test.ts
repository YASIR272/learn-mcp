import type { Client } from "pg";
import { env, exports } from "cloudflare:workers";
import { beforeAll, expect, it } from "vite-plus/test";
import sql001 from "../db/migrations/001_staging_flat_sales.sql?raw";
import sql002 from "../db/migrations/002_1nf_atomic_lines.sql?raw";
import sql003 from "../db/migrations/003_2nf_entities.sql?raw";
import sql004 from "../db/migrations/004_3nf_categories_and_constraints.sql?raw";
import sql005 from "../db/migrations/005_least_privilege_and_rls.sql?raw";
import sql006 from "../db/migrations/006_grant_set_role_connector.sql?raw";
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

async function expectPgError(
	client: Client,
	sql: string,
	params: unknown[],
	pattern: RegExp,
	message?: string,
): Promise<void> {
	await client.query("SAVEPOINT test_guard");
	try {
		await expect(client.query(sql, params), message).rejects.toThrow(pattern);
	} finally {
		await client.query("ROLLBACK TO SAVEPOINT test_guard");
		await client.query("RELEASE SAVEPOINT test_guard");
	}
}

function getTestDatabaseUrl(): string {
	const url = (env.TEST_DATABASE_URL ?? env.DATABASE_URL ?? "").trim();
	if (!url || url.includes("USER:PASSWORD@HOST")) {
		throw new Error(
			"Step 06 tests require a real Postgres/Neon test database. Set TEST_DATABASE_URL (or DATABASE_URL) in .dev.vars.",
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
			{ filename: "005_least_privilege_and_rls.sql", sql: sql005 },
			{ filename: "006_grant_set_role_connector.sql", sql: sql006 },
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

it("enforces least privilege (rolbypassrls=false), FORCE RLS, and Lesson 19.10 gap closures in Postgres", async () => {
	const dbUrl = getTestDatabaseUrl();
	await withPgClient(dbUrl, async (client) => {
		// 1. Connector role MUST NOT have BYPASSRLS, SUPERUSER, CREATEDB, or CREATEROLE.
		const roleRes = await client.query<{
			rolbypassrls: boolean;
			rolsuper: boolean;
			rolcreatedb: boolean;
			rolcreaterole: boolean;
		}>(
			`SELECT rolbypassrls, rolsuper, rolcreatedb, rolcreaterole
			 FROM pg_roles
			 WHERE rolname = 'stockroom_connector'`,
		);
		expect(roleRes.rows.length).toBe(1);
		expect(roleRes.rows[0].rolbypassrls).toBe(false);
		expect(roleRes.rows[0].rolsuper).toBe(false);
		expect(roleRes.rows[0].rolcreatedb).toBe(false);
		expect(roleRes.rows[0].rolcreaterole).toBe(false);

		// 2. Every business table MUST have ENABLE and FORCE ROW LEVEL SECURITY.
		const rlsRes = await client.query<{
			relname: string;
			relrowsecurity: boolean;
			relforcerowsecurity: boolean;
		}>(
			`SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity
			 FROM pg_class c
			 INNER JOIN pg_namespace n ON n.oid = c.relnamespace
			 WHERE n.nspname = 'public'
			   AND c.relname = ANY($1::text[])
			 ORDER BY c.relname ASC`,
			[["categories", "customers", "order_items", "orders", "products"]],
		);
		expect(rlsRes.rows.length).toBe(5);
		for (const row of rlsRes.rows) {
			expect(row.relrowsecurity, `${row.relname} missing ENABLE RLS`).toBe(true);
			expect(row.relforcerowsecurity, `${row.relname} missing FORCE RLS`).toBe(true);
		}

		// 3. Neither owner nor connector may TRUNCATE any business table (Lesson 19.10).
		for (const table of ["order_items", "orders", "products", "customers", "categories"]) {
			await expect(client.query(`TRUNCATE TABLE ${table}`)).rejects.toThrow(/permission denied/i);
		}

		// 4. Connector role cannot run DDL (CREATE TABLE), truncate, or hold membership in owner role.
		const ownerRow = await client.query<{ owner: string }>(`SELECT current_user AS owner`);
		const ownerRole = ownerRow.rows[0]?.owner ?? "neondb_owner";
		const escalationCheck = await client.query<{ can_escalate: boolean }>(
			`SELECT pg_has_role('stockroom_connector', $1, 'MEMBER') AS can_escalate`,
			[ownerRole],
		);
		expect(escalationCheck.rows[0]?.can_escalate).toBe(false);

		await client.query("BEGIN");
		try {
			await client.query("SET LOCAL ROLE stockroom_connector");
			await expectPgError(
				client,
				`CREATE TABLE public.should_fail (id INT)`,
				[],
				/permission denied/i,
			);
			await expectPgError(client, `TRUNCATE TABLE orders`, [], /permission denied/i);
		} finally {
			await client.query("ROLLBACK");
		}

		// 5. Transaction-local set_config('app.tenant_id', $1, true) resets after COMMIT (pooled connection safety).
		// Note: In Neon, `neondb_owner` inherits BYPASSRLS via `neon_superuser`, which is why the Worker MUST
		// connect as `stockroom_connector` (NOBYPASSRLS). Here we test two back-to-back transactions as
		// `stockroom_connector` on the same connection to prove `app.tenant_id` never leaks across pooled calls.
		await client.query("BEGIN");
		await client.query("SET LOCAL ROLE stockroom_connector");
		await client.query(`SELECT set_config('app.tenant_id', 'org_demo_stockroom', true)`);
		const insideTx = await client.query<{ cnt: string }>(
			`SELECT COUNT(*)::text AS cnt FROM orders`,
		);
		expect(Number(insideTx.rows[0]?.cnt ?? "0")).toBeGreaterThan(0);
		await client.query("COMMIT");

		await client.query("BEGIN");
		try {
			await client.query("SET LOCAL ROLE stockroom_connector");
			const afterCommitSetting = await client.query<{ val: string | null }>(
				`SELECT NULLIF(current_setting('app.tenant_id', true), '') AS val`,
			);
			expect(afterCommitSetting.rows[0]?.val).toBeNull();
			const outsideTx = await client.query<{ cnt: string }>(
				`SELECT COUNT(*)::text AS cnt FROM orders`,
			);
			expect(Number(outsideTx.rows[0]?.cnt ?? "-1")).toBe(0);
		} finally {
			await client.query("ROLLBACK");
		}
	});
});

it("runs list_orders pagination, get_sales_summary, transactional create_order, and data matrix isolation", async () => {
	const alice = await obtainAccessTokenForNewUser({
		name: "Alice Admin",
		email: "alice-step06@stockroom.test",
		password: "Password123!",
	});
	const bob = await obtainAccessTokenForNewUser({
		name: "Bob Other",
		email: "bob-step06@otherco.test",
		password: "Password123!",
	});

	const dbUrl = getTestDatabaseUrl();
	await withPgClient(dbUrl, async (client) => {
		await seedCompanyFromDemo(client, alice.orgId);
	});

	// 1. tools/list includes all Step 05 + Step 06 tools.
	const toolsRes = await postMcp(
		{ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
		alice.token,
	);
	const toolNames = (toolsRes.json.result?.tools ?? []).map((t) => t.name);
	expect(toolNames).toContain("list_orders");
	expect(toolNames).toContain("get_sales_summary");
	expect(toolNames).toContain("create_order");
	expect(toolNames).toContain("describe_schema");

	// 2. list_orders keyset pagination walks all 25 seeded orders without overlap.
	const seenOrderIds: string[] = [];
	let cursor: string | undefined;
	for (let page = 0; page < 4; page++) {
		const pageRes = await postMcp(
			{
				jsonrpc: "2.0",
				id: 10 + page,
				method: "tools/call",
				params: {
					name: "list_orders",
					arguments: { limit: 10, ...(cursor ? { cursor } : {}) },
				},
			},
			alice.token,
		);
		expect(pageRes.json.result?.isError).not.toBe(true);
		const sc = pageRes.json.result?.structuredContent as {
			orders: Array<{ orderId: string }>;
			hasMore: boolean;
			nextCursor: string | null;
		};
		for (const ord of sc.orders) {
			expect(seenOrderIds).not.toContain(ord.orderId);
			seenOrderIds.push(ord.orderId);
		}
		if (!sc.hasMore) {
			expect(sc.nextCursor).toBeNull();
			break;
		}
		expect(sc.nextCursor).toBeTruthy();
		cursor = sc.nextCursor ?? undefined;
	}
	expect(seenOrderIds.length).toBe(25);

	// 3. list_orders filtering (status + customerId + productId).
	const filteredRes = await postMcp(
		{
			jsonrpc: "2.0",
			id: 20,
			method: "tools/call",
			params: {
				name: "list_orders",
				arguments: { status: "pending", limit: 10 },
			},
		},
		alice.token,
	);
	expect(filteredRes.json.result?.isError).not.toBe(true);
	const pendingOrders = filteredRes.json.result?.structuredContent?.orders as Array<{
		orderId: string;
		status: string;
	}>;
	expect(pendingOrders.length).toBe(1);
	expect(pendingOrders[0].orderId).toBe("ORD-1025");

	// 4. get_sales_summary works by month, product, and customer.
	for (const groupBy of ["month", "product", "customer"] as const) {
		const sumRes = await postMcp(
			{
				jsonrpc: "2.0",
				id: 25,
				method: "tools/call",
				params: { name: "get_sales_summary", arguments: { groupBy, limit: 12 } },
			},
			alice.token,
		);
		expect(sumRes.json.result?.isError).not.toBe(true);
		const sc = sumRes.json.result?.structuredContent as {
			groupBy: string;
			totals: { orderCount: number; revenue: number };
			rows: Array<Record<string, unknown>>;
		};
		expect(sc.groupBy).toBe(groupBy);
		expect(sc.totals.orderCount).toBe(24); // 25 seeded minus 1 cancelled
		expect(sc.rows.length).toBeGreaterThan(0);
	}

	// 5. create_order inserts header + lines in one transaction, copying catalog_price -> unit_price.
	const createRes = await postMcp(
		{
			jsonrpc: "2.0",
			id: 30,
			method: "tools/call",
			params: {
				name: "create_order",
				arguments: {
					customerId: "cust_orders",
					orderDate: "2026-12-16",
					status: "paid",
					items: [
						{ productId: "prod_basmati_rice_25kg", quantity: 2 },
						{ productId: "prod_green_tea_1kg", quantity: 3 },
					],
				},
			},
		},
		alice.token,
	);
	expect(createRes.json.result?.isError).not.toBe(true);
	const created = createRes.json.result?.structuredContent as {
		orderId: string;
		orderTotal: number;
		lineCount: number;
		lines: Array<{ productId: string; unitPrice: number; quantity: number }>;
	};
	expect(created.lineCount).toBe(2);
	// Basmati Rice 25kg current catalog_price is 45.00; Green Tea 1kg is 31.00 => 90 + 93 = 183.00
	expect(created.orderTotal).toBe(183);
	expect(created.lines[0].unitPrice).toBe(45);
	expect(created.lines[1].unitPrice).toBe(31);

	// 6. create_order rolls back / rejects invalid item with zero orphan headers left behind.
	const badOrderRes = await postMcp(
		{
			jsonrpc: "2.0",
			id: 31,
			method: "tools/call",
			params: {
				name: "create_order",
				arguments: {
					customerId: "cust_orders",
					orderDate: "2026-12-16",
					status: "pending",
					items: [
						{ productId: "prod_basmati_rice_25kg", quantity: 1 },
						{ productId: "prod_does_not_exist", quantity: 1 },
					],
				},
			},
		},
		alice.token,
	);
	expect(badOrderRes.json.result?.isError).toBe(true);
	expect(badOrderRes.json.result?.content?.[0]?.text).toBe(
		"Product 'prod_does_not_exist' not found.",
	);

	// Verify Alice now has exactly 26 orders (25 seeded + 1 valid create_order, 0 orphans).
	const verifyCountRes = await postMcp(
		{
			jsonrpc: "2.0",
			id: 32,
			method: "tools/call",
			params: { name: "describe_schema", arguments: { includeStaging: false } },
		},
		alice.token,
	);
	const ordersTableInfo = (
		verifyCountRes.json.result?.structuredContent?.tables as
			| Array<{
					table: string;
					companyRowCount: number;
			  }>
			| undefined
	)?.find((t) => t.table === "orders");
	expect(ordersTableInfo?.companyRowCount).toBe(26);

	// 7. Lesson 19.10: Identical "not found" error whether customer is missing or belongs to another company.
	const bobMissingCustRes = await postMcp(
		{
			jsonrpc: "2.0",
			id: 40,
			method: "tools/call",
			params: {
				name: "create_order",
				arguments: {
					customerId: "cust_never_existed",
					items: [{ productId: "prod_basmati_rice_25kg", quantity: 1 }],
				},
			},
		},
		bob.token,
	);
	const bobAliceCustRes = await postMcp(
		{
			jsonrpc: "2.0",
			id: 41,
			method: "tools/call",
			params: {
				name: "create_order",
				arguments: {
					customerId: "cust_orders", // Exists in Alice's company, NOT Bob's!
					items: [{ productId: "prod_basmati_rice_25kg", quantity: 1 }],
				},
			},
		},
		bob.token,
	);
	expect(bobMissingCustRes.json.result?.isError).toBe(true);
	expect(bobAliceCustRes.json.result?.isError).toBe(true);
	expect(bobMissingCustRes.json.result?.content?.[0]?.text).toBe(
		"Customer 'cust_never_existed' not found.",
	);
	expect(bobAliceCustRes.json.result?.content?.[0]?.text).toBe("Customer 'cust_orders' not found.");

	// 8. Tool-level Data Matrix: Bob sees zero rows across all read tools even when Alice has 26 orders.
	const bobOrdersRes = await postMcp(
		{
			jsonrpc: "2.0",
			id: 42,
			method: "tools/call",
			params: { name: "list_orders", arguments: { limit: 10 } },
		},
		bob.token,
	);
	expect(bobOrdersRes.json.result?.isError).not.toBe(true);
	expect(bobOrdersRes.json.result?.structuredContent?.orders).toEqual([]);

	const bobSummaryRes = await postMcp(
		{
			jsonrpc: "2.0",
			id: 43,
			method: "tools/call",
			params: { name: "get_sales_summary", arguments: { groupBy: "month", limit: 12 } },
		},
		bob.token,
	);
	expect(bobSummaryRes.json.result?.isError).not.toBe(true);
	expect(bobSummaryRes.json.result?.structuredContent?.rows).toEqual([]);

	// 9. Table-level Data Matrix (Lesson 19.12):
	// Act as stockroom_connector (a) set to Bob's orgId AND (b) outside forTenant (no app.tenant_id set).
	// Every business table must return 0 of Alice's rows, reject cross-tenant INSERT (WITH CHECK),
	// and update/delete 0 of Alice's rows.
	await withPgClient(dbUrl, async (client) => {
		const scenarios = [
			{ label: "as Bob (other company)", tenantId: bob.orgId },
			{ label: "outside forTenant (no app.tenant_id)", tenantId: null },
		];

		for (const scenario of scenarios) {
			await client.query("BEGIN");
			try {
				await client.query("SET LOCAL ROLE stockroom_connector");
				if (scenario.tenantId) {
					await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [scenario.tenantId]);
				}

				for (const table of ["categories", "customers", "products", "orders", "order_items"]) {
					const selectRes = await client.query<{ cnt: string }>(
						`SELECT COUNT(*)::text AS cnt FROM ${table} WHERE org_id = $1`,
						[alice.orgId],
					);
					expect(
						Number(selectRes.rows[0]?.cnt ?? "-1"),
						`${scenario.label}: SELECT leaked from ${table}`,
					).toBe(0);

					const delRes = await client.query(`DELETE FROM ${table} WHERE org_id = $1`, [
						alice.orgId,
					]);
					expect(delRes.rowCount ?? -1, `${scenario.label}: DELETE affected ${table}`).toBe(0);
				}

				// Cross-tenant UPDATE test on customers & orders
				const updCust = await client.query(
					`UPDATE customers SET city = 'Hacked' WHERE org_id = $1`,
					[alice.orgId],
				);
				expect(updCust.rowCount ?? -1, `${scenario.label}: UPDATE affected customers`).toBe(0);

				const updOrd = await client.query(
					`UPDATE orders SET status = 'cancelled' WHERE org_id = $1`,
					[alice.orgId],
				);
				expect(updOrd.rowCount ?? -1, `${scenario.label}: UPDATE affected orders`).toBe(0);

				// Cross-tenant INSERT test on every business table (tests WITH CHECK on all 5 policies).
				await expectPgError(
					client,
					`INSERT INTO categories (org_id, category_id, name, description)
					 VALUES ($1, 'cat_leak', 'Leak', 'Should fail')`,
					[alice.orgId],
					/row-level security/i,
					`${scenario.label}: INSERT into categories must be blocked by RLS WITH CHECK`,
				);

				await expectPgError(
					client,
					`INSERT INTO customers (org_id, customer_id, name, email, city)
					 VALUES ($1, 'cust_leak', 'Leak', 'leak@test.pk', 'Karachi')`,
					[alice.orgId],
					/row-level security/i,
					`${scenario.label}: INSERT into customers must be blocked by RLS WITH CHECK`,
				);

				await expectPgError(
					client,
					`INSERT INTO products (org_id, product_id, sku, name, catalog_price, category_id)
					 VALUES ($1, 'prod_leak', 'SKU-LEAK', 'Leak Item', 10.00, 'cat_grains_staples')`,
					[alice.orgId],
					/row-level security/i,
					`${scenario.label}: INSERT into products must be blocked by RLS WITH CHECK`,
				);

				await expectPgError(
					client,
					`INSERT INTO orders (org_id, order_id, customer_id, order_date, status)
					 VALUES ($1, 'ORD-LEAK', 'cust_orders', '2026-12-16', 'pending')`,
					[alice.orgId],
					/row-level security/i,
					`${scenario.label}: INSERT into orders must be blocked by RLS WITH CHECK`,
				);

				await expectPgError(
					client,
					`INSERT INTO order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
					 VALUES ($1, 'ORD-1001', 99, 'prod_basmati_rice_25kg', 1, 45.00)`,
					[alice.orgId],
					/row-level security/i,
					`${scenario.label}: INSERT into order_items must be blocked by RLS WITH CHECK`,
				);
			} finally {
				await client.query("ROLLBACK");
			}
		}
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
