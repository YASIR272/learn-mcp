import { betterAuth } from "better-auth";
import { buildAuthOptions } from "./auth-config.ts";

export interface AuthEnv {
	DB: D1Database;
	BETTER_AUTH_SECRET?: string;
	BETTER_AUTH_URL?: string;
}

export interface OrgMembership {
	orgId: string;
	role: string;
}

export interface CompanyMemberInfo {
	userId: string;
	name: string;
	email: string;
	role: string;
	joinedAt: string;
}

export interface UserOrganizationSummary {
	id: string;
	name: string;
	slug: string;
	role: string;
}

export function normalizeBaseUrl(rawUrl: string): string {
	const parsed = new URL(rawUrl);
	return parsed.origin;
}

export function resolveAuthSecret(env: AuthEnv, baseURL: string): string {
	const secret = env.BETTER_AUTH_SECRET?.trim();
	if (secret && secret.length >= 32) {
		return secret;
	}
	const parsed = new URL(baseURL);
	if (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1") {
		return "local-dev-only-better-auth-secret-32bytes";
	}
	throw new Error("BETTER_AUTH_SECRET must be configured as a Worker secret in production.");
}

export async function resolveOrgMembership(
	db: D1Database,
	userId: string,
	orgId?: string | null,
): Promise<OrgMembership | null> {
	if (orgId) {
		const row = await db
			.prepare(
				`SELECT "organizationId", "role" FROM "member" WHERE "userId" = ? AND "organizationId" = ? LIMIT 1`,
			)
			.bind(userId, orgId)
			.first<{ organizationId: string; role: string }>();
		if (!row) {
			return null;
		}
		return { orgId: row.organizationId, role: row.role };
	}

	const firstRow = await db
		.prepare(
			`SELECT "organizationId", "role" FROM "member" WHERE "userId" = ? ORDER BY "createdAt" ASC LIMIT 1`,
		)
		.bind(userId)
		.first<{ organizationId: string; role: string }>();
	if (!firstRow) {
		return null;
	}
	return { orgId: firstRow.organizationId, role: firstRow.role };
}

export async function ensurePersonalOrganization(
	db: D1Database,
	user: { id: string; name?: string | null; email: string },
): Promise<string> {
	const existing = await resolveOrgMembership(db, user.id, null);
	if (existing) {
		return existing.orgId;
	}

	const orgId = `org_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
	const memberId = `mem_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
	const displayName = (user.name?.trim() || user.email.split("@")[0] || "Personal").slice(0, 60);
	const slug = `personal-${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
	const nowIso = new Date().toISOString();

	await db.batch([
		db
			.prepare(`INSERT INTO "organization" ("id", "name", "slug", "createdAt") VALUES (?, ?, ?, ?)`)
			.bind(orgId, `${displayName}'s Workspace`, slug, nowIso),
		db
			.prepare(
				`INSERT INTO "member" ("id", "organizationId", "userId", "role", "createdAt") VALUES (?, ?, ?, ?, ?)`,
			)
			.bind(memberId, orgId, user.id, "admin", nowIso),
	]);

	return orgId;
}

export async function listUserOrganizations(
	db: D1Database,
	userId: string,
): Promise<UserOrganizationSummary[]> {
	const result = await db
		.prepare(
			`SELECT o."id", o."name", o."slug", m."role"
			 FROM "member" m
			 INNER JOIN "organization" o ON o."id" = m."organizationId"
			 WHERE m."userId" = ?
			 ORDER BY m."createdAt" ASC`,
		)
		.bind(userId)
		.all<UserOrganizationSummary>();
	return result.results ?? [];
}

export async function listCompanyMembers(
	db: D1Database,
	orgId: string,
): Promise<CompanyMemberInfo[]> {
	const result = await db
		.prepare(
			`SELECT m."userId" AS userId, u."name" AS name, u."email" AS email, m."role" AS role, m."createdAt" AS joinedAt
			 FROM "member" m
			 INNER JOIN "user" u ON u."id" = m."userId"
			 WHERE m."organizationId" = ?
			 ORDER BY m."createdAt" ASC`,
		)
		.bind(orgId)
		.all<CompanyMemberInfo>();
	return result.results ?? [];
}

/**
 * Instantiate Better Auth per request on Cloudflare D1 (never cache a module-level singleton on Workers).
 */
export function createAuth(env: AuthEnv, requestOrigin?: string) {
	const configuredUrl = env.BETTER_AUTH_URL?.trim();
	const baseURL = normalizeBaseUrl(configuredUrl || requestOrigin || "http://localhost:8787");
	const secret = resolveAuthSecret(env, baseURL);
	const mcpResourceUrl = `${baseURL}/mcp`;

	return betterAuth(
		buildAuthOptions(env.DB, {
			secret,
			baseURL,
			mcpResourceUrl,
			ensurePersonalOrg: (user) => ensurePersonalOrganization(env.DB, user),
			resolveOrgMembership: (userId, orgId) => resolveOrgMembership(env.DB, userId, orgId),
		}),
	);
}
