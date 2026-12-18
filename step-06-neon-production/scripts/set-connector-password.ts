import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { withPgClient } from "../src/db.ts";

function loadDevVars(envPath: string): Record<string, string> {
	if (!existsSync(envPath)) {
		return {};
	}
	const result: Record<string, string> = {};
	for (const line of readFileSync(envPath, "utf8").split(/\r?\n/)) {
		const trimmed = line.trim();
		if (!trimmed || trimmed.startsWith("#")) continue;
		const eqIndex = trimmed.indexOf("=");
		if (eqIndex <= 0) continue;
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
	const envKey = useTestDb ? "TEST_DATABASE_URL" : "DATABASE_URL";
	const devVars = loadDevVars(resolve(process.cwd(), ".dev.vars"));
	const ownerUrl = (process.env[envKey] ?? devVars[envKey] ?? "").trim();

	if (!ownerUrl || ownerUrl.includes("USER:PASSWORD@HOST")) {
		throw new Error(`Missing ${envKey} in environment or .dev.vars.`);
	}

	const password = (process.env.CONNECTOR_PASSWORD ?? "").trim() || randomBytes(24).toString("hex");
	if (!/^[A-Za-z0-9_-]{16,128}$/.test(password)) {
		throw new Error("CONNECTOR_PASSWORD must be 16-128 alphanumeric/-/_ characters.");
	}

	await withPgClient(ownerUrl, async (client) => {
		const roleCheck = await client.query<{ rolbypassrls: boolean }>(
			`SELECT rolbypassrls FROM pg_roles WHERE rolname = 'stockroom_connector'`,
		);
		if (roleCheck.rows.length === 0) {
			throw new Error("Role stockroom_connector does not exist yet. Run db:migrate first.");
		}
		if (roleCheck.rows[0].rolbypassrls) {
			throw new Error("Refusing to use stockroom_connector because rolbypassrls is true.");
		}
		await client.query(`ALTER ROLE stockroom_connector WITH LOGIN PASSWORD '${password}'`);
	});

	const parsed = new URL(ownerUrl);
	const directHost = parsed.hostname.replace("-pooler.", ".");
	const connectorUrl = `postgresql://stockroom_connector:${password}@${directHost}${parsed.pathname}?sslmode=require`;

	console.log(`Updated password for stockroom_connector on ${parsed.hostname}.`);
	console.log(`Connector password (keep private, paste into hyperdrive.json): ${password}`);
	console.log(`Connector URL (for .dev.vars if needed): ${connectorUrl}`);
}

main().catch((err: unknown) => {
	console.error(err instanceof Error ? err.message : err);
	process.exit(1);
});
