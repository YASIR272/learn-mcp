import { Client } from "pg";

const closingClients = new WeakSet<Client>();

/**
 * Create a Postgres Client with an attached error listener so dropped idle
 * connections are logged safely without crashing the Worker or logging row data.
 */
export function createPgClient(connectionString: string): Client {
	const client = new Client({ connectionString });
	client.on("error", (err: Error) => {
		// pg-cloudflare aborts its readable stream during intentional client.end(), emitting this close error.
		if (closingClients.has(client) && err.message.includes("This socket has been closed")) {
			return;
		}
		console.error("Postgres client connection error:", err.name);
	});
	return client;
}

/**
 * Open a per-request Postgres Client, run `fn`, and always close the connection.
 * Used by migration and seeding scripts (and non-tenant setup checks).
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
		await client.end().catch(() => {});
	}
}

/**
 * Resolve the Postgres connection string for business queries:
 * prefer Cloudflare Hyperdrive (pooled connection with query caching disabled),
 * falling back to DATABASE_URL only if Hyperdrive is not yet bound.
 */
export function resolveDbConnectionString(env: {
	HYPERDRIVE?: { connectionString: string };
	DATABASE_URL?: string;
}): string | undefined {
	const hyperdriveUrl = env.HYPERDRIVE?.connectionString?.trim();
	if (hyperdriveUrl) {
		return hyperdriveUrl;
	}
	const directUrl = env.DATABASE_URL?.trim();
	return directUrl || undefined;
}

/**
 * Run a tenant-scoped database operation inside a single transaction.
 * Calls `set_config('app.tenant_id', $1, true)` so the setting lasts ONLY for
 * this transaction and never leaks across pooled Hyperdrive connections.
 */
export async function forTenant<T>(
	connectionString: string,
	orgId: string,
	fn: (client: Client) => Promise<T>,
): Promise<T> {
	const cleanOrgId = orgId.trim();
	if (!cleanOrgId) {
		throw new Error("Tenant orgId is required for database access.");
	}

	return await withPgClient(connectionString, async (client) => {
		await client.query("BEGIN");
		try {
			await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [cleanOrgId]);
			const result = await fn(client);
			await client.query("COMMIT");
			return result;
		} catch (err) {
			await client.query("ROLLBACK").catch(() => {});
			throw err;
		}
	});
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
 * Respects FORCE ROW LEVEL SECURITY by setting `app.tenant_id` to 'org_demo_stockroom'
 * to read the demo rows, then switching `app.tenant_id` to `targetOrgId` before inserting.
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
		await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [demoOrg]);

		const demoCategories = await client.query<{
			category_id: string;
			name: string;
			description: string;
		}>(`SELECT category_id, name, description FROM categories WHERE org_id = $1`, [demoOrg]);

		const demoCustomers = await client.query<{
			customer_id: string;
			name: string;
			email: string;
			city: string;
		}>(`SELECT customer_id, name, email, city FROM customers WHERE org_id = $1`, [demoOrg]);

		const demoProducts = await client.query<{
			product_id: string;
			sku: string;
			name: string;
			catalog_price: string;
			category_id: string;
		}>(
			`SELECT product_id, sku, name, catalog_price::text, category_id FROM products WHERE org_id = $1`,
			[demoOrg],
		);

		const demoOrders = await client.query<{
			order_id: string;
			customer_id: string;
			order_date: string;
			status: string;
		}>(
			`SELECT order_id, customer_id, TO_CHAR(order_date, 'YYYY-MM-DD') AS order_date, status FROM orders WHERE org_id = $1`,
			[demoOrg],
		);

		const demoOrderItems = await client.query<{
			order_id: string;
			line_no: number;
			product_id: string;
			quantity: number;
			unit_price: string;
		}>(
			`SELECT order_id, line_no, product_id, quantity, unit_price::text FROM order_items WHERE org_id = $1`,
			[demoOrg],
		);

		await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [targetOrgId]);

		let categoriesCopied = 0;
		for (const row of demoCategories.rows) {
			const res = await client.query(
				`INSERT INTO categories (org_id, category_id, name, description)
				 VALUES ($1, $2, $3, $4)
				 ON CONFLICT (org_id, category_id) DO NOTHING`,
				[targetOrgId, row.category_id, row.name, row.description],
			);
			categoriesCopied += res.rowCount ?? 0;
		}

		let customersCopied = 0;
		for (const row of demoCustomers.rows) {
			const res = await client.query(
				`INSERT INTO customers (org_id, customer_id, name, email, city)
				 VALUES ($1, $2, $3, $4, $5)
				 ON CONFLICT (org_id, customer_id) DO NOTHING`,
				[targetOrgId, row.customer_id, row.name, row.email, row.city],
			);
			customersCopied += res.rowCount ?? 0;
		}

		let productsCopied = 0;
		for (const row of demoProducts.rows) {
			const res = await client.query(
				`INSERT INTO products (org_id, product_id, sku, name, catalog_price, category_id)
				 VALUES ($1, $2, $3, $4, $5::numeric, $6)
				 ON CONFLICT (org_id, product_id) DO NOTHING`,
				[targetOrgId, row.product_id, row.sku, row.name, row.catalog_price, row.category_id],
			);
			productsCopied += res.rowCount ?? 0;
		}

		let ordersCopied = 0;
		for (const row of demoOrders.rows) {
			const res = await client.query(
				`INSERT INTO orders (org_id, order_id, customer_id, order_date, status)
				 VALUES ($1, $2, $3, $4::date, $5)
				 ON CONFLICT (org_id, order_id) DO NOTHING`,
				[targetOrgId, row.order_id, row.customer_id, row.order_date, row.status],
			);
			ordersCopied += res.rowCount ?? 0;
		}

		let orderItemsCopied = 0;
		for (const row of demoOrderItems.rows) {
			const res = await client.query(
				`INSERT INTO order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
				 VALUES ($1, $2, $3, $4, $5, $6::numeric)
				 ON CONFLICT (org_id, order_id, line_no) DO NOTHING`,
				[targetOrgId, row.order_id, row.line_no, row.product_id, row.quantity, row.unit_price],
			);
			orderItemsCopied += res.rowCount ?? 0;
		}

		await client.query("COMMIT");
		return {
			orgId: targetOrgId,
			categoriesCopied,
			customersCopied,
			productsCopied,
			ordersCopied,
			orderItemsCopied,
		};
	} catch (err) {
		await client.query("ROLLBACK").catch(() => {});
		throw err;
	}
}
