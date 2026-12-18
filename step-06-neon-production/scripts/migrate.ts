import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { applyMigrations, withPgClient } from "../src/db.ts";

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

async function main(): Promise<void> {
	const useTestDb = process.argv.includes("--test");
	const devVars = loadDevVars(resolve(process.cwd(), ".dev.vars"));
	const envKey = useTestDb ? "TEST_DATABASE_URL" : "DATABASE_URL";
	const connectionString = (process.env[envKey] ?? devVars[envKey] ?? "").trim();

	if (!connectionString || connectionString.includes("USER:PASSWORD@HOST")) {
		throw new Error(
			`Missing ${envKey}. Set it in .dev.vars or as an environment variable before running migrations.`,
		);
	}

	const migrationsDir = resolve(process.cwd(), "db", "migrations");
	const files = readdirSync(migrationsDir)
		.filter((name) => name.endsWith(".sql"))
		.sort((a, b) => a.localeCompare(b));

	if (files.length === 0) {
		throw new Error(`No .sql files found in ${migrationsDir}`);
	}

	const migrations = files.map((filename) => ({
		filename,
		sql: readFileSync(resolve(migrationsDir, filename), "utf8"),
	}));

	const result = await withPgClient(connectionString, (client) =>
		applyMigrations(client, migrations),
	);

	console.log(`Target: ${envKey}`);
	console.log(`Applied (${result.applied.length}): ${result.applied.join(", ") || "none"}`);
	console.log(`Skipped (${result.skipped.length}): ${result.skipped.join(", ") || "none"}`);
}

main().catch((err: unknown) => {
	console.error(err instanceof Error ? err.message : err);
	process.exit(1);
});
