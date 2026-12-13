import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import type { BetterAuthOptions } from "better-auth/types";
import { jwt, organization } from "better-auth/plugins";
import { createCimdFetcher } from "./cimd.ts";

export interface AuthBuildConfig {
	secret: string;
	baseURL: string;
	mcpResourceUrl: string;
	ensurePersonalOrg?: (user: {
		id: string;
		name?: string | null;
		email: string;
	}) => Promise<string>;
	resolveOrgMembership?: (
		userId: string,
		orgId?: string | null,
	) => Promise<{ orgId: string; role: string } | null>;
}

export function buildAuthOptions(
	database: BetterAuthOptions["database"],
	config: AuthBuildConfig,
): BetterAuthOptions {
	return {
		database,
		secret: config.secret,
		baseURL: config.baseURL,
		trustedOrigins: [config.baseURL, "http://localhost:8787", "http://127.0.0.1:8787"],
		emailAndPassword: {
			enabled: true,
			autoSignIn: true,
		},
		databaseHooks: {
			user: {
				create: {
					after: async (user) => {
						if (config.ensurePersonalOrg) {
							await config.ensurePersonalOrg({
								id: user.id,
								name: user.name,
								email: user.email,
							});
						}
					},
				},
			},
			session: {
				create: {
					before: async (session) => {
						if (!config.resolveOrgMembership) {
							return { data: session };
						}
						const activeOrgId = (session as Record<string, unknown>).activeOrganizationId as
							| string
							| undefined;
						if (activeOrgId) {
							const valid = await config.resolveOrgMembership(session.userId, activeOrgId);
							if (valid) {
								return { data: session };
							}
						}
						const first = await config.resolveOrgMembership(session.userId, null);
						if (first) {
							return {
								data: {
									...session,
									activeOrganizationId: first.orgId,
								},
							};
						}
						return { data: session };
					},
				},
			},
		},
		plugins: [
			jwt(),
			organization({
				allowUserToCreateOrganization: true,
				creatorRole: "admin",
			}),
			mcp({
				loginPage: "/login",
				consentPage: "/consent",
				resource: config.mcpResourceUrl,
				allowDynamicClientRegistration: true,
				allowUnauthenticatedClientRegistration: true,
				refreshTokenReuseInterval: 0,
				scopes: ["openid", "profile", "email", "offline_access", "notes:read", "notes:write"],
				postLogin: {
					page: "/consent",
					shouldRedirect: async ({ user, session, isContinuation }) => {
						if (isContinuation) {
							return false;
						}
						const activeOrgId = (session as Record<string, unknown>).activeOrganizationId as
							| string
							| undefined;
						if (activeOrgId && config.resolveOrgMembership) {
							const membership = await config.resolveOrgMembership(user.id, activeOrgId);
							if (membership) {
								return false;
							}
						}
						if (config.ensurePersonalOrg) {
							await config.ensurePersonalOrg({
								id: user.id,
								name: user.name,
								email: user.email,
							});
						}
						return false;
					},
					consentReferenceId: async ({ user, session }) => {
						const activeOrgId = (session as Record<string, unknown>).activeOrganizationId as
							| string
							| undefined;
						if (config.resolveOrgMembership) {
							const membership = await config.resolveOrgMembership(user.id, activeOrgId ?? null);
							if (membership) {
								return membership.orgId;
							}
						}
						if (config.ensurePersonalOrg) {
							return await config.ensurePersonalOrg({
								id: user.id,
								name: user.name,
								email: user.email,
							});
						}
						throw new Error("User does not belong to any company.");
					},
				},
				customAccessTokenClaims: async ({ user, referenceId }) => {
					if (!user) {
						return {};
					}
					if (config.resolveOrgMembership) {
						const membership = await config.resolveOrgMembership(user.id, referenceId ?? null);
						if (!membership) {
							throw new Error("User is no longer a member of the selected company.");
						}
						return {
							orgId: membership.orgId,
							role: membership.role,
						};
					}
					return referenceId ? { orgId: referenceId } : {};
				},
			}),
			cimd({
				fetchClientMetadataResource: createCimdFetcher(),
				metadataProfile: "mcp-2026-07-28",
			}),
		],
	};
}
