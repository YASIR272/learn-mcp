import { DatabaseSync } from "node:sqlite";
import { betterAuth } from "better-auth";
import { buildAuthOptions } from "./auth-config.ts";

// CLI-only entrypoint for `npx auth generate` (Better Auth CLI uses Kysely/SQLite directly).
const sqlite = new DatabaseSync(":memory:");

export const auth = betterAuth(
	buildAuthOptions(sqlite, {
		secret: "cli-schema-generation-placeholder-secret-32chars",
		baseURL: "http://localhost:8787",
		mcpResourceUrl: "http://localhost:8787/mcp",
	}),
);
