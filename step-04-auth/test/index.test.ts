import { env, exports } from "cloudflare:workers";
import { beforeAll, expect, it } from "vite-plus/test";
import migrationSql from "../migrations/0001_better_auth_init.sql?raw";
import { createCimdFetcher } from "../src/cimd.ts";

interface JsonRpcResponse {
	jsonrpc: string;
	id: number;
	result?: {
		tools?: Array<{ name: string }>;
		resources?: Array<{ uri: string; name: string; title?: string }>;
		contents?: Array<{ uri: string; text?: string }>;
		prompts?: Array<{ name: string }>;
		content?: Array<{ type: string; text?: string }>;
		structuredContent?: Record<string, unknown>;
		isError?: boolean;
	};
	error?: { code: number; message: string };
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

async function obtainAccessTokenForNewUser(params: {
	name: string;
	email: string;
	password: string;
}): Promise<{ token: string; userId: string; orgId: string }> {
	// 1. Register a public OAuth client via DCR fallback.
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

	// 2. Sign up the user (creates personal company with role 'admin' and sets session cookie).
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
	authUrl.searchParams.set("scope", "openid profile email offline_access notes:read notes:write");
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

beforeAll(async () => {
	const statements = migrationSql
		.split(/;\s*\n/)
		.map((s) => s.trim())
		.filter(Boolean);
	for (const stmt of statements) {
		await env.DB.prepare(stmt).run();
	}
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

	const asRes = await exports.default.fetch(
		"http://localhost/.well-known/oauth-authorization-server/api/auth",
	);
	expect(asRes.status).toBe(200);
	const asMeta = (await asRes.json()) as {
		client_id_metadata_document_supported?: boolean;
		registration_endpoint?: string;
	};
	expect(asMeta.client_id_metadata_document_supported).toBe(true);
	expect(asMeta.registration_endpoint).toContain("/oauth2/register");
});

it("isolates notes per org and user, and blocks non-admin members from list_company_members", async () => {
	const alice = await obtainAccessTokenForNewUser({
		name: "Alice Admin",
		email: "alice@stockroom.test",
		password: "Password123!",
	});
	const bob = await obtainAccessTokenForNewUser({
		name: "Bob Other",
		email: "bob@otherco.test",
		password: "Password123!",
	});

	// Alice creates a note in her workspace.
	const created = await postMcp(
		{
			jsonrpc: "2.0",
			id: 10,
			method: "tools/call",
			params: {
				name: "create_note",
				arguments: {
					title: "Alice Confidential Note",
					body: "Private Karachi Foods pricing terms.",
					tags: ["pricing"],
					priority: "high",
				},
			},
		},
		alice.token,
	);
	expect(created.status).toBe(200);
	const aliceNote = created.json.result?.structuredContent?.note as { id: string };
	expect(aliceNote?.id).toMatch(/^note_/);

	// Bob sees 0 notes and cannot read or delete Alice's note.
	const bobList = await postMcp(
		{ jsonrpc: "2.0", id: 11, method: "tools/call", params: { name: "list_notes", arguments: {} } },
		bob.token,
	);
	expect(bobList.json.result?.structuredContent?.notes).toEqual([]);

	const bobGet = await postMcp(
		{
			jsonrpc: "2.0",
			id: 12,
			method: "tools/call",
			params: { name: "get_note", arguments: { id: aliceNote.id } },
		},
		bob.token,
	);
	expect(bobGet.json.result?.isError).toBe(true);
	expect(bobGet.json.result?.content?.[0]?.text).toContain("No note found");

	const bobReadResource = await postMcp(
		{
			jsonrpc: "2.0",
			id: 13,
			method: "resources/read",
			params: { uri: `note://${aliceNote.id}` },
		},
		bob.token,
	);
	expect(bobReadResource.json.error?.code).toBe(-32602);

	// Alice (admin) can list her company's members.
	const aliceMembers = await postMcp(
		{
			jsonrpc: "2.0",
			id: 14,
			method: "tools/call",
			params: { name: "list_company_members", arguments: {} },
		},
		alice.token,
	);
	expect(aliceMembers.json.result?.isError).not.toBe(true);
	const members = aliceMembers.json.result?.structuredContent?.members as Array<{
		email: string;
		role: string;
	}>;
	expect(members.some((m) => m.email === "alice@stockroom.test" && m.role === "admin")).toBe(true);

	// Create Carol and add her to Alice's company as a 'member' (then sign in as Carol in Alice's org).
	const carolSignUp = await exports.default.fetch("http://localhost/api/auth/sign-up/email", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({
			name: "Carol Member",
			email: "carol@stockroom.test",
			password: "Password123!",
		}),
	});
	expect(carolSignUp.status).toBe(200);
	const carolData = (await carolSignUp.json()) as { user: { id: string } };
	const carolCookie = extractCookies(carolSignUp);

	// Point Carol's membership to Alice's org with role 'member'.
	await env.DB.prepare(`DELETE FROM "member" WHERE "userId" = ?`).bind(carolData.user.id).run();
	await env.DB.prepare(
		`INSERT INTO "member" ("id", "organizationId", "userId", "role", "createdAt") VALUES (?, ?, ?, ?, ?)`,
	)
		.bind(
			`mem_${crypto.randomUUID().slice(0, 12)}`,
			alice.orgId,
			carolData.user.id,
			"member",
			new Date().toISOString(),
		)
		.run();
	await env.DB.prepare(`UPDATE "session" SET "activeOrganizationId" = ? WHERE "userId" = ?`)
		.bind(alice.orgId, carolData.user.id)
		.run();

	const regRes = await exports.default.fetch("http://localhost/api/auth/oauth2/register", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({
			client_name: "Carol Test Client",
			application_type: "native",
			redirect_uris: ["http://127.0.0.1:49153/callback"],
			token_endpoint_auth_method: "none",
			grant_types: ["authorization_code"],
			response_types: ["code"],
		}),
	});
	expect(regRes.status).toBe(201);
	const carolClient = (await regRes.json()) as { client_id: string };
	const carolAuth = await exchangeCodeForUserSession({
		clientId: carolClient.client_id,
		redirectUri: "http://127.0.0.1:49153/callback",
		cookie: carolCookie,
		userId: carolData.user.id,
		orgId: alice.orgId,
	});

	// Carol (member in Alice's org) is blocked from list_company_members with 403-style error AND cannot read Alice's personal notes.
	const carolMembers = await postMcp(
		{
			jsonrpc: "2.0",
			id: 15,
			method: "tools/call",
			params: { name: "list_company_members", arguments: {} },
		},
		carolAuth.token,
	);
	expect(carolMembers.json.result?.isError).toBe(true);
	expect(carolMembers.json.result?.content?.[0]?.text).toContain("403");

	const carolReadAliceNote = await postMcp(
		{
			jsonrpc: "2.0",
			id: 16,
			method: "tools/call",
			params: { name: "get_note", arguments: { id: aliceNote.id } },
		},
		carolAuth.token,
	);
	expect(carolReadAliceNote.json.result?.isError).toBe(true);
});

it("refuses HTTP redirects (301, 302, 303, 307, 308) in CIMD fetcher and allows 304 Not Modified", async () => {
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

	const privateFetcher = createCimdFetcher();
	await expect(privateFetcher("https://127.0.0.1/client.json")).rejects.toThrow(/public host/i);
	await expect(privateFetcher("http://chatgpt.com/oauth/client.json")).rejects.toThrow(/HTTPS/i);
});
