import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { seedCompanyFromDemo, withPgClient } from "../src/db.ts";

function loadDevVars(envPath: string): Record<string, string> {
	if (!existsSync(envPath)) {
		return {};
	}
	const result: Record<string, string> = {};
	const lines = readFileSync(envPath, "utf8").split(/\r?\n/);
	for (const line of lines) {
		const trimmed = line.trim();
		if (!trimmed || trimmed.startsWith("#")) {
			continue;
		}
		const eqIndex = trimmed.indexOf("=");
		if (eqIndex <= 0) {
			continue;
		}
		const key = trimmed.slice(0, eqIndex).trim();
		const value = trimmed
			.slice(eqIndex + 1)
			.trim()
			.replace(/^["']|["']$/g, "");
		result[key] = value;
	}
	return result;
}

function resolveTargetOrgId(): string {
	const argIdx = process.argv.findIndex((arg) => arg === "--org");
	if (argIdx >= 0 && process.argv[argIdx + 1]) {
		return process.argv[argIdx + 1].trim();
	}
	const inlineArg = process.argv.find((arg) => arg.startsWith("--org="));
	if (inlineArg) {
		return inlineArg.slice("--org=".length).trim();
	}
	if (process.env.SEED_ORG_ID) {
		return process.env.SEED_ORG_ID.trim();
	}
	throw new Error(
		"Pass your company orgId with --org <orgId> (for example: npm run db:seed -- --org org_abc123). You can read your orgId by calling list_company_members once signed in.",
	);
}

async function main(): Promise<void> {
	const targetOrgId = resolveTargetOrgId();
	const devVars = loadDevVars(resolve(process.cwd(), ".dev.vars"));
	const connectionString = (process.env.DATABASE_URL ?? devVars.DATABASE_URL ?? "").trim();

	if (!connectionString || connectionString.includes("USER:PASSWORD@HOST")) {
		throw new Error("Missing DATABASE_URL in environment or .dev.vars.");
	}

	console.log("Target Neon host:", new URL(connectionString).hostname);

	const summary = await withPgClient(connectionString, (client) =>
		seedCompanyFromDemo(client, targetOrgId),
	);

	console.log("Seeded company from org_demo_stockroom:", summary);
}

main().catch((err: unknown) => {
	console.error(err instanceof Error ? err.message : err);
	process.exit(1);
});
