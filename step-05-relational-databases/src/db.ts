import { Client } from "pg";

const closingClients = new WeakSet<Client>();

/**
 * Create a Postgres Client with an attached error listener so dropped idle
 * connections are logged rather than crashing the Worker with an unhandled error.
 */
export function createPgClient(connectionString: string): Client {
	const client = new Client({ connectionString });
	client.on("error", (err: Error) => {
		// pg-cloudflare aborts its readable stream during intentional client.end(), emitting this close error.
		if (closingClients.has(client) && err.message.includes("This socket has been closed")) {
			return;
		}
		console.error("Postgres client error:", err.message);
	});
	return client;
}

/**
 * Open a per-request Postgres Client, run `fn`, and always close the connection.
 */
export async function withPgClient<T>(
	connectionString: string,
	fn: (client: Client) => Promise<T>,
): Promise<T> {
	const client = createPgClient(connectionString);
	await client.connect();
	try {
		return await fn(client);
	} finally {
		closingClients.add(client);
		await client.end().catch((err: unknown) => {
			console.error("Error closing Postgres client:", err);
		});
	}
}

export interface MigrationFile {
	filename: string;
	sql: string;
}

/**
 * Apply numbered SQL migrations once, in filename order, recording each file in
 * `schema_migrations`. Uses a single transaction per migration file.
 */
export async function applyMigrations(
	client: Client,
	migrations: MigrationFile[],
): Promise<{ applied: string[]; skipped: string[] }> {
	await client.query(`
		CREATE TABLE IF NOT EXISTS schema_migrations (
			filename TEXT PRIMARY KEY,
			applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
		);
	`);

	const existing = await client.query<{ filename: string }>(
		`SELECT filename FROM schema_migrations ORDER BY filename ASC`,
	);
	const alreadyApplied = new Set(existing.rows.map((r) => r.filename));

	const applied: string[] = [];
	const skipped: string[] = [];

	const sorted = [...migrations].sort((a, b) => a.filename.localeCompare(b.filename));
	for (const migration of sorted) {
		if (alreadyApplied.has(migration.filename)) {
			skipped.push(migration.filename);
			continue;
		}
		await client.query("BEGIN");
		try {
			await client.query(migration.sql);
			await client.query(`INSERT INTO schema_migrations (filename) VALUES ($1)`, [
				migration.filename,
			]);
			await client.query("COMMIT");
			applied.push(migration.filename);
		} catch (err) {
			await client.query("ROLLBACK").catch(() => {});
			throw err;
		}
	}

	return { applied, skipped };
}

/**
 * Copy all normalized 3NF demo data from 'org_demo_stockroom' into a target company org_id.
 * Idempotent: skips rows that already exist for the target company.
 */
export async function seedCompanyFromDemo(
	client: Client,
	targetOrgId: string,
): Promise<{
	orgId: string;
	categoriesCopied: number;
	customersCopied: number;
	productsCopied: number;
	ordersCopied: number;
	orderItemsCopied: number;
}> {
	const demoOrg = "org_demo_stockroom";
	if (!targetOrgId.trim()) {
		throw new Error("Target orgId cannot be empty.");
	}
	if (targetOrgId === demoOrg) {
		throw new Error("Target orgId must differ from the demo org.");
	}

	await client.query("BEGIN");
	try {
		const catRes = await client.query(
			`INSERT INTO categories (org_id, category_id, name, description)
			 SELECT $1, category_id, name, description
			 FROM categories
			 WHERE org_id = $2
			 ON CONFLICT (org_id, category_id) DO NOTHING`,
			[targetOrgId, demoOrg],
		);

		const custRes = await client.query(
			`INSERT INTO customers (org_id, customer_id, name, email, city)
			 SELECT $1, customer_id, name, email, city
			 FROM customers
			 WHERE org_id = $2
			 ON CONFLICT (org_id, customer_id) DO NOTHING`,
			[targetOrgId, demoOrg],
		);

		const prodRes = await client.query(
			`INSERT INTO products (org_id, product_id, sku, name, catalog_price, category_id)
			 SELECT $1, product_id, sku, name, catalog_price, category_id
			 FROM products
			 WHERE org_id = $2
			 ON CONFLICT (org_id, product_id) DO NOTHING`,
			[targetOrgId, demoOrg],
		);

		const ordRes = await client.query(
			`INSERT INTO orders (org_id, order_id, customer_id, order_date, status)
			 SELECT $1, order_id, customer_id, order_date, status
			 FROM orders
			 WHERE org_id = $2
			 ON CONFLICT (org_id, order_id) DO NOTHING`,
			[targetOrgId, demoOrg],
		);

		const itemRes = await client.query(
			`INSERT INTO order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
			 SELECT $1, order_id, line_no, product_id, quantity, unit_price
			 FROM order_items
			 WHERE org_id = $2
			 ON CONFLICT (org_id, order_id, line_no) DO NOTHING`,
			[targetOrgId, demoOrg],
		);

		await client.query("COMMIT");
		return {
			orgId: targetOrgId,
			categoriesCopied: catRes.rowCount ?? 0,
			customersCopied: custRes.rowCount ?? 0,
			productsCopied: prodRes.rowCount ?? 0,
			ordersCopied: ordRes.rowCount ?? 0,
			orderItemsCopied: itemRes.rowCount ?? 0,
		};
	} catch (err) {
		await client.query("ROLLBACK").catch(() => {});
		throw err;
	}
}
