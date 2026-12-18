import type { Client } from "pg";
import { z } from "zod";

export const BusinessQuestionSchema = z.enum([
	"monthly_revenue",
	"top_products",
	"best_customers",
	"revenue_by_category",
	"revenue_by_city",
	"order_status_breakdown",
	"average_order_value",
	"repeat_customers",
	"products_never_ordered",
	"recent_orders",
]);

export type BusinessQuestion = z.infer<typeof BusinessQuestionSchema>;

export const DesignComparisonSchema = z.enum([
	"customer_cities",
	"monthly_revenue",
	"top_products",
	"unorderable_products",
]);

export type DesignComparison = z.infer<typeof DesignComparisonSchema>;

export interface ColumnSchemaInfo {
	name: string;
	dataType: string;
	nullable: boolean;
}

export interface ForeignKeySchemaInfo {
	constraintName: string;
	columns: string[];
	referencesTable: string;
	referencesColumns: string[];
}

export interface TableSchemaInfo {
	schema: string;
	table: string;
	primaryKey: string[];
	foreignKeys: ForeignKeySchemaInfo[];
	columns: ColumnSchemaInfo[];
	companyRowCount: number | null;
}

export async function fetchSchemaDescription(
	client: Client,
	orgId: string,
	includeStaging: boolean,
): Promise<TableSchemaInfo[]> {
	const schemas = includeStaging ? ["public", "staging"] : ["public"];
	const targetTables = includeStaging
		? ["categories", "customers", "products", "orders", "order_items", "flat_sales", "sales_1nf"]
		: ["categories", "customers", "products", "orders", "order_items"];

	const colsRes = await client.query<{
		table_schema: string;
		table_name: string;
		column_name: string;
		data_type: string;
		is_nullable: string;
	}>(
		`SELECT table_schema, table_name, column_name, data_type, is_nullable
		 FROM information_schema.columns
		 WHERE table_schema = ANY($1::text[])
		   AND table_name = ANY($2::text[])
		 ORDER BY table_schema ASC, table_name ASC, ordinal_position ASC`,
		[schemas, targetTables],
	);

	const pkRes = await client.query<{
		table_schema: string;
		table_name: string;
		column_name: string;
	}>(
		`SELECT tc.table_schema, tc.table_name, kcu.column_name
		 FROM information_schema.table_constraints tc
		 INNER JOIN information_schema.key_column_usage kcu
		   ON tc.constraint_name = kcu.constraint_name
		  AND tc.table_schema = kcu.table_schema
		 WHERE tc.constraint_type = 'PRIMARY KEY'
		   AND tc.table_schema = ANY($1::text[])
		   AND tc.table_name = ANY($2::text[])
		 ORDER BY tc.table_schema, tc.table_name, kcu.ordinal_position`,
		[schemas, targetTables],
	);

	const fkRes = await client.query<{
		table_schema: string;
		table_name: string;
		constraint_name: string;
		column_name: string;
		ref_table: string;
		ref_column: string;
	}>(
		`SELECT
			tc.table_schema,
			tc.table_name,
			tc.constraint_name,
			kcu.column_name,
			rcu.table_name AS ref_table,
			rcu.column_name AS ref_column
		 FROM information_schema.table_constraints tc
		 INNER JOIN information_schema.referential_constraints rc
		   ON rc.constraint_name = tc.constraint_name
		  AND rc.constraint_schema = tc.table_schema
		 INNER JOIN information_schema.key_column_usage kcu
		   ON kcu.constraint_name = tc.constraint_name
		  AND kcu.table_schema = tc.table_schema
		 INNER JOIN information_schema.key_column_usage rcu
		   ON rcu.constraint_name = rc.unique_constraint_name
		  AND rcu.table_schema = rc.unique_constraint_schema
		  AND rcu.ordinal_position = kcu.position_in_unique_constraint
		 WHERE tc.constraint_type = 'FOREIGN KEY'
		   AND tc.table_schema = ANY($1::text[])
		   AND tc.table_name = ANY($2::text[])
		 ORDER BY tc.table_schema, tc.table_name, tc.constraint_name, kcu.ordinal_position`,
		[schemas, targetTables],
	);

	const countRes = await client.query<{ table_name: string; row_count: string }>(
		`SELECT 'categories' AS table_name, COUNT(*)::text AS row_count FROM categories WHERE org_id = $1
		 UNION ALL
		 SELECT 'customers', COUNT(*)::text FROM customers WHERE org_id = $1
		 UNION ALL
		 SELECT 'products', COUNT(*)::text FROM products WHERE org_id = $1
		 UNION ALL
		 SELECT 'orders', COUNT(*)::text FROM orders WHERE org_id = $1
		 UNION ALL
		 SELECT 'order_items', COUNT(*)::text FROM order_items WHERE org_id = $1`,
		[orgId],
	);

	const countMap = new Map<string, number>();
	for (const r of countRes.rows) {
		countMap.set(r.table_name, Number(r.row_count));
	}

	const tableMap = new Map<string, TableSchemaInfo>();
	for (const row of colsRes.rows) {
		const key = `${row.table_schema}.${row.table_name}`;
		let entry = tableMap.get(key);
		if (!entry) {
			entry = {
				schema: row.table_schema,
				table: row.table_name,
				primaryKey: [],
				foreignKeys: [],
				columns: [],
				companyRowCount: row.table_schema === "public" ? (countMap.get(row.table_name) ?? 0) : null,
			};
			tableMap.set(key, entry);
		}
		entry.columns.push({
			name: row.column_name,
			dataType: row.data_type,
			nullable: row.is_nullable === "YES",
		});
	}

	for (const row of pkRes.rows) {
		const entry = tableMap.get(`${row.table_schema}.${row.table_name}`);
		if (entry) {
			entry.primaryKey.push(row.column_name);
		}
	}

	const fkGroupMap = new Map<string, ForeignKeySchemaInfo>();
	for (const row of fkRes.rows) {
		const tableEntry = tableMap.get(`${row.table_schema}.${row.table_name}`);
		if (!tableEntry) {
			continue;
		}
		const fkKey = `${row.table_schema}.${row.table_name}.${row.constraint_name}`;
		let fk = fkGroupMap.get(fkKey);
		if (!fk) {
			fk = {
				constraintName: row.constraint_name,
				columns: [],
				referencesTable: row.ref_table,
				referencesColumns: [],
			};
			fkGroupMap.set(fkKey, fk);
			tableEntry.foreignKeys.push(fk);
		}
		if (!fk.columns.includes(row.column_name)) {
			fk.columns.push(row.column_name);
		}
		if (!fk.referencesColumns.includes(row.ref_column)) {
			fk.referencesColumns.push(row.ref_column);
		}
	}

	return Array.from(tableMap.values());
}

export async function runBusinessQuestion(
	client: Client,
	orgId: string,
	question: BusinessQuestion,
	limit: number,
): Promise<{
	summary: string;
	rows: Array<Record<string, string | number | boolean | null>>;
	hasCompanyData: boolean;
}> {
	const countCheck = await client.query<{ cnt: string }>(
		`SELECT COUNT(*)::text AS cnt FROM customers WHERE org_id = $1`,
		[orgId],
	);
	const hasCompanyData = Number(countCheck.rows[0]?.cnt ?? "0") > 0;

	switch (question) {
		case "monthly_revenue": {
			const res = await client.query<{
				month: string;
				order_count: string;
				revenue: string;
			}>(
				`SELECT
					TO_CHAR(DATE_TRUNC('month', o.order_date), 'YYYY-MM') AS month,
					COUNT(DISTINCT o.order_id)::text AS order_count,
					COALESCE(SUM(oi.quantity * oi.unit_price), 0)::text AS revenue
				 FROM orders o
				 INNER JOIN order_items oi
				   ON oi.org_id = o.org_id AND oi.order_id = o.order_id
				 WHERE o.org_id = $1
				   AND o.status <> 'cancelled'
				 GROUP BY DATE_TRUNC('month', o.order_date)
				 ORDER BY month ASC
				 LIMIT $2`,
				[orgId, limit],
			);
			const rows = res.rows.map((r) => ({
				month: r.month,
				orderCount: Number(r.order_count),
				revenue: Number(r.revenue),
			}));
			return {
				hasCompanyData,
				rows,
				summary: rows.length
					? rows
							.map((r) => `- ${r.month}: $${r.revenue.toFixed(2)} (${r.orderCount} orders)`)
							.join("\n")
					: "No non-cancelled orders found for your company.",
			};
		}

		case "top_products": {
			const res = await client.query<{
				product_id: string;
				product_name: string;
				category_name: string;
				units_sold: string;
				revenue: string;
			}>(
				`SELECT
					p.product_id,
					p.name AS product_name,
					cat.name AS category_name,
					SUM(oi.quantity)::text AS units_sold,
					SUM(oi.quantity * oi.unit_price)::text AS revenue
				 FROM order_items oi
				 INNER JOIN orders o
				   ON o.org_id = oi.org_id AND o.order_id = oi.order_id
				 INNER JOIN products p
				   ON p.org_id = oi.org_id AND p.product_id = oi.product_id
				 INNER JOIN categories cat
				   ON cat.org_id = p.org_id AND cat.category_id = p.category_id
				 WHERE oi.org_id = $1
				   AND o.status <> 'cancelled'
				 GROUP BY p.product_id, p.name, cat.name
				 ORDER BY SUM(oi.quantity * oi.unit_price) DESC, p.name ASC
				 LIMIT $2`,
				[orgId, limit],
			);
			const rows = res.rows.map((r) => ({
				productId: r.product_id,
				productName: r.product_name,
				categoryName: r.category_name,
				unitsSold: Number(r.units_sold),
				revenue: Number(r.revenue),
			}));
			return {
				hasCompanyData,
				rows,
				summary: rows.length
					? rows
							.map(
								(r) =>
									`- ${r.productName} (${r.categoryName}): $${r.revenue.toFixed(2)} across ${r.unitsSold} units`,
							)
							.join("\n")
					: "No product sales found for your company.",
			};
		}

		case "best_customers": {
			const res = await client.query<{
				customer_id: string;
				customer_name: string;
				city: string;
				order_count: string;
				total_spend: string;
			}>(
				`SELECT
					c.customer_id,
					c.name AS customer_name,
					c.city,
					COUNT(DISTINCT o.order_id)::text AS order_count,
					COALESCE(SUM(oi.quantity * oi.unit_price), 0)::text AS total_spend
				 FROM customers c
				 INNER JOIN orders o
				   ON o.org_id = c.org_id AND o.customer_id = c.customer_id
				 INNER JOIN order_items oi
				   ON oi.org_id = o.org_id AND oi.order_id = o.order_id
				 WHERE c.org_id = $1
				   AND o.status <> 'cancelled'
				 GROUP BY c.customer_id, c.name, c.city
				 ORDER BY SUM(oi.quantity * oi.unit_price) DESC, c.name ASC
				 LIMIT $2`,
				[orgId, limit],
			);
			const rows = res.rows.map((r) => ({
				customerId: r.customer_id,
				customerName: r.customer_name,
				city: r.city,
				orderCount: Number(r.order_count),
				totalSpend: Number(r.total_spend),
			}));
			return {
				hasCompanyData,
				rows,
				summary: rows.length
					? rows
							.map(
								(r) =>
									`- ${r.customerName} (${r.city}): $${r.totalSpend.toFixed(2)} across ${r.orderCount} orders`,
							)
							.join("\n")
					: "No customer sales found for your company.",
			};
		}

		case "revenue_by_category": {
			const res = await client.query<{
				category_id: string;
				category_name: string;
				units_sold: string;
				revenue: string;
			}>(
				`SELECT
					cat.category_id,
					cat.name AS category_name,
					COALESCE(SUM(oi.quantity), 0)::text AS units_sold,
					COALESCE(SUM(oi.quantity * oi.unit_price), 0)::text AS revenue
				 FROM categories cat
				 LEFT JOIN products p
				   ON p.org_id = cat.org_id AND p.category_id = cat.category_id
				 LEFT JOIN order_items oi
				   ON oi.org_id = p.org_id AND oi.product_id = p.product_id
				 LEFT JOIN orders o
				   ON o.org_id = oi.org_id AND o.order_id = oi.order_id AND o.status <> 'cancelled'
				 WHERE cat.org_id = $1
				 GROUP BY cat.category_id, cat.name
				 ORDER BY COALESCE(SUM(CASE WHEN o.order_id IS NOT NULL THEN oi.quantity * oi.unit_price ELSE 0 END), 0) DESC, cat.name ASC
				 LIMIT $2`,
				[orgId, limit],
			);
			const rows = res.rows.map((r) => ({
				categoryId: r.category_id,
				categoryName: r.category_name,
				unitsSold: Number(r.units_sold),
				revenue: Number(r.revenue),
			}));
			return {
				hasCompanyData,
				rows,
				summary: rows.length
					? rows
							.map((r) => `- ${r.categoryName}: $${r.revenue.toFixed(2)} (${r.unitsSold} units)`)
							.join("\n")
					: "No categories found for your company.",
			};
		}

		case "revenue_by_city": {
			const res = await client.query<{
				city: string;
				order_count: string;
				revenue: string;
			}>(
				`SELECT
					c.city,
					COUNT(DISTINCT o.order_id)::text AS order_count,
					COALESCE(SUM(oi.quantity * oi.unit_price), 0)::text AS revenue
				 FROM customers c
				 INNER JOIN orders o
				   ON o.org_id = c.org_id AND o.customer_id = c.customer_id
				 INNER JOIN order_items oi
				   ON oi.org_id = o.org_id AND oi.order_id = o.order_id
				 WHERE c.org_id = $1
				   AND o.status <> 'cancelled'
				 GROUP BY c.city
				 ORDER BY SUM(oi.quantity * oi.unit_price) DESC, c.city ASC
				 LIMIT $2`,
				[orgId, limit],
			);
			const rows = res.rows.map((r) => ({
				city: r.city,
				orderCount: Number(r.order_count),
				revenue: Number(r.revenue),
			}));
			return {
				hasCompanyData,
				rows,
				summary: rows.length
					? rows
							.map((r) => `- ${r.city}: $${r.revenue.toFixed(2)} (${r.orderCount} orders)`)
							.join("\n")
					: "No city sales found for your company.",
			};
		}

		case "order_status_breakdown": {
			const res = await client.query<{
				status: string;
				order_count: string;
				total_value: string;
			}>(
				`SELECT
					o.status,
					COUNT(DISTINCT o.order_id)::text AS order_count,
					COALESCE(SUM(oi.quantity * oi.unit_price), 0)::text AS total_value
				 FROM orders o
				 LEFT JOIN order_items oi
				   ON oi.org_id = o.org_id AND oi.order_id = o.order_id
				 WHERE o.org_id = $1
				 GROUP BY o.status
				 ORDER BY COUNT(DISTINCT o.order_id) DESC, o.status ASC
				 LIMIT $2`,
				[orgId, limit],
			);
			const rows = res.rows.map((r) => ({
				status: r.status,
				orderCount: Number(r.order_count),
				totalValue: Number(r.total_value),
			}));
			return {
				hasCompanyData,
				rows,
				summary: rows.length
					? rows
							.map((r) => `- ${r.status}: ${r.orderCount} orders ($${r.totalValue.toFixed(2)})`)
							.join("\n")
					: "No orders found for your company.",
			};
		}

		case "average_order_value": {
			const res = await client.query<{
				order_count: string;
				avg_order_value: string;
				min_order_value: string;
				max_order_value: string;
			}>(
				`WITH order_totals AS (
					SELECT o.order_id, SUM(oi.quantity * oi.unit_price) AS order_total
					FROM orders o
					INNER JOIN order_items oi
					  ON oi.org_id = o.org_id AND oi.order_id = o.order_id
					WHERE o.org_id = $1
					  AND o.status <> 'cancelled'
					GROUP BY o.order_id
				)
				SELECT
					COUNT(*)::text AS order_count,
					COALESCE(ROUND(AVG(order_total), 2), 0)::text AS avg_order_value,
					COALESCE(MIN(order_total), 0)::text AS min_order_value,
					COALESCE(MAX(order_total), 0)::text AS max_order_value
				FROM order_totals`,
				[orgId],
			);
			const row = res.rows[0];
			const orderCount = Number(row?.order_count ?? "0");
			const avgOrderValue = Number(row?.avg_order_value ?? "0");
			const minOrderValue = Number(row?.min_order_value ?? "0");
			const maxOrderValue = Number(row?.max_order_value ?? "0");
			return {
				hasCompanyData,
				rows: [
					{
						orderCount,
						avgOrderValue,
						minOrderValue,
						maxOrderValue,
					},
				],
				summary:
					orderCount > 0
						? `Across ${orderCount} non-cancelled orders: average $${avgOrderValue.toFixed(2)}, min $${minOrderValue.toFixed(2)}, max $${maxOrderValue.toFixed(2)}.`
						: "No non-cancelled orders found for your company.",
			};
		}

		case "repeat_customers": {
			const res = await client.query<{
				customer_id: string;
				customer_name: string;
				city: string;
				order_count: string;
				total_spend: string;
			}>(
				`SELECT
					c.customer_id,
					c.name AS customer_name,
					c.city,
					COUNT(DISTINCT o.order_id)::text AS order_count,
					COALESCE(SUM(oi.quantity * oi.unit_price), 0)::text AS total_spend
				 FROM customers c
				 INNER JOIN orders o
				   ON o.org_id = c.org_id AND o.customer_id = c.customer_id
				 INNER JOIN order_items oi
				   ON oi.org_id = o.org_id AND oi.order_id = o.order_id
				 WHERE c.org_id = $1
				   AND o.status <> 'cancelled'
				 GROUP BY c.customer_id, c.name, c.city
				 HAVING COUNT(DISTINCT o.order_id) >= 2
				 ORDER BY COUNT(DISTINCT o.order_id) DESC, SUM(oi.quantity * oi.unit_price) DESC
				 LIMIT $2`,
				[orgId, limit],
			);
			const rows = res.rows.map((r) => ({
				customerId: r.customer_id,
				customerName: r.customer_name,
				city: r.city,
				orderCount: Number(r.order_count),
				totalSpend: Number(r.total_spend),
			}));
			return {
				hasCompanyData,
				rows,
				summary: rows.length
					? rows
							.map(
								(r) =>
									`- ${r.customerName} (${r.city}): ${r.orderCount} orders, $${r.totalSpend.toFixed(2)}`,
							)
							.join("\n")
					: "No repeat customers (2+ non-cancelled orders) found.",
			};
		}

		case "products_never_ordered": {
			const res = await client.query<{
				product_id: string;
				sku: string;
				product_name: string;
				category_name: string;
				catalog_price: string;
			}>(
				`SELECT
					p.product_id,
					p.sku,
					p.name AS product_name,
					cat.name AS category_name,
					p.catalog_price::text
				 FROM products p
				 INNER JOIN categories cat
				   ON cat.org_id = p.org_id AND cat.category_id = p.category_id
				 LEFT JOIN order_items oi
				   ON oi.org_id = p.org_id AND oi.product_id = p.product_id
				 WHERE p.org_id = $1
				   AND oi.product_id IS NULL
				 ORDER BY p.name ASC
				 LIMIT $2`,
				[orgId, limit],
			);
			const rows = res.rows.map((r) => ({
				productId: r.product_id,
				sku: r.sku,
				productName: r.product_name,
				categoryName: r.category_name,
				catalogPrice: Number(r.catalog_price),
			}));
			return {
				hasCompanyData,
				rows,
				summary: rows.length
					? rows
							.map(
								(r) =>
									`- ${r.productName} (${r.sku}, ${r.categoryName}): catalog price $${r.catalogPrice.toFixed(2)} — 0 orders yet`,
							)
							.join("\n")
					: "Every catalog product has been ordered at least once.",
			};
		}

		case "recent_orders": {
			const res = await client.query<{
				order_id: string;
				order_date: string;
				status: string;
				customer_name: string;
				city: string;
				line_count: string;
				order_total: string;
			}>(
				`SELECT
					o.order_id,
					TO_CHAR(o.order_date, 'YYYY-MM-DD') AS order_date,
					o.status,
					c.name AS customer_name,
					c.city,
					COUNT(oi.line_no)::text AS line_count,
					COALESCE(SUM(oi.quantity * oi.unit_price), 0)::text AS order_total
				 FROM orders o
				 INNER JOIN customers c
				   ON c.org_id = o.org_id AND c.customer_id = o.customer_id
				 LEFT JOIN order_items oi
				   ON oi.org_id = o.org_id AND oi.order_id = o.order_id
				 WHERE o.org_id = $1
				 GROUP BY o.order_id, o.order_date, o.status, c.name, c.city
				 ORDER BY o.order_date DESC, o.order_id DESC
				 LIMIT $2`,
				[orgId, limit],
			);
			const rows = res.rows.map((r) => ({
				orderId: r.order_id,
				orderDate: r.order_date,
				status: r.status,
				customerName: r.customer_name,
				city: r.city,
				lineCount: Number(r.line_count),
				orderTotal: Number(r.order_total),
			}));
			return {
				hasCompanyData,
				rows,
				summary: rows.length
					? rows
							.map(
								(r) =>
									`- ${r.orderId} (${r.orderDate}, ${r.status}): ${r.customerName} (${r.city}) — ${r.lineCount} lines, $${r.orderTotal.toFixed(2)}`,
							)
							.join("\n")
					: "No orders found for your company.",
			};
		}
	}
}

export async function runDesignComparison(
	client: Client,
	orgId: string,
	comparison: DesignComparison,
): Promise<{
	comparison: DesignComparison;
	anomalyType: string;
	flatDesignResult: Array<Record<string, string | number | boolean | null>>;
	normalizedDesignResult: Array<Record<string, string | number | boolean | null>>;
	explanation: string;
}> {
	switch (comparison) {
		case "customer_cities": {
			const flatRes = await client.query<{
				customer_name: string;
				cities_seen: string[];
				row_count: string;
			}>(
				`SELECT
					customer_name,
					ARRAY_AGG(DISTINCT customer_city ORDER BY customer_city) AS cities_seen,
					COUNT(*)::text AS row_count
				 FROM staging.flat_sales
				 GROUP BY customer_name
				 ORDER BY CARDINALITY(ARRAY_AGG(DISTINCT customer_city)) DESC, customer_name ASC`,
			);

			const normRes = await client.query<{
				customer_name: string;
				city: string;
				order_count: string;
			}>(
				`SELECT
					c.name AS customer_name,
					c.city,
					COUNT(o.order_id)::text AS order_count
				 FROM customers c
				 LEFT JOIN orders o
				   ON o.org_id = c.org_id AND o.customer_id = c.customer_id
				 WHERE c.org_id = $1
				 GROUP BY c.customer_id, c.name, c.city
				 ORDER BY c.name ASC`,
				[orgId],
			);

			return {
				comparison,
				anomalyType: "Update anomaly (duplicated customer city across order rows)",
				flatDesignResult: flatRes.rows.map((r) => ({
					customerName: r.customer_name,
					citiesSeen: r.cities_seen.join(" | "),
					distinctCityCount: r.cities_seen.length,
					repeatedRows: Number(r.row_count),
				})),
				normalizedDesignResult: normRes.rows.map((r) => ({
					customerName: r.customer_name,
					city: r.city,
					orderCount: Number(r.order_count),
				})),
				explanation:
					"In staging.flat_sales, Karachi Foods appears in both 'Karachi' and 'Lahore' because changing their city updated only newer rows (update anomaly). In the 3NF customers table, each customer has exactly one row, so updating the city in one place keeps every order consistent.",
			};
		}

		case "monthly_revenue": {
			const flatRes = await client.query<{
				month: string;
				calculable_revenue: string;
				unparseable_multi_product_rows: string;
			}>(
				`SELECT
					TO_CHAR(DATE_TRUNC('month', order_date), 'YYYY-MM') AS month,
					COALESCE(SUM(CASE WHEN quantity ~ '^[0-9]+$' THEN quantity::INTEGER * unit_price ELSE 0 END), 0)::text AS calculable_revenue,
					COUNT(*) FILTER (WHERE quantity !~ '^[0-9]+$')::text AS unparseable_multi_product_rows
				 FROM staging.flat_sales
				 GROUP BY DATE_TRUNC('month', order_date)
				 ORDER BY month ASC`,
			);

			const normRes = await client.query<{
				month: string;
				revenue: string;
				order_count: string;
			}>(
				`SELECT
					TO_CHAR(DATE_TRUNC('month', o.order_date), 'YYYY-MM') AS month,
					COALESCE(SUM(oi.quantity * oi.unit_price), 0)::text AS revenue,
					COUNT(DISTINCT o.order_id)::text AS order_count
				 FROM orders o
				 INNER JOIN order_items oi
				   ON oi.org_id = o.org_id AND oi.order_id = o.order_id
				 WHERE o.org_id = $1
				   AND o.status <> 'cancelled'
				 GROUP BY DATE_TRUNC('month', o.order_date)
				 ORDER BY month ASC`,
				[orgId],
			);

			return {
				comparison,
				anomalyType: "1NF violation (multi-product cells break numeric aggregation)",
				flatDesignResult: flatRes.rows.map((r) => ({
					month: r.month,
					calculableRevenue: Number(r.calculable_revenue),
					skippedMultiProductRows: Number(r.unparseable_multi_product_rows),
				})),
				normalizedDesignResult: normRes.rows.map((r) => ({
					month: r.month,
					revenue: Number(r.revenue),
					orderCount: Number(r.order_count),
				})),
				explanation:
					"In staging.flat_sales, months with multi-product cells like '2, 2' in quantity cannot be cast to an integer, so SQL either crashes or skips those rows (months 2026-02, 2026-06, 2026-11). Also the flat table has no order status, so cancelled orders inflate totals. In 3NF, every order_items row is atomic and typed, and historical unit_price is preserved even after catalog price updates.",
			};
		}

		case "top_products": {
			const flatRes = await client.query<{
				product_cell: string;
				row_count: string;
			}>(
				`SELECT
					product_name AS product_cell,
					COUNT(*)::text AS row_count
				 FROM staging.flat_sales
				 GROUP BY product_name
				 ORDER BY COUNT(*) DESC, product_name ASC`,
			);

			const normRes = await client.query<{
				product_name: string;
				units_sold: string;
				revenue: string;
			}>(
				`SELECT
					p.name AS product_name,
					SUM(oi.quantity)::text AS units_sold,
					SUM(oi.quantity * oi.unit_price)::text AS revenue
				 FROM order_items oi
				 INNER JOIN orders o
				   ON o.org_id = oi.org_id AND o.order_id = oi.order_id
				 INNER JOIN products p
				   ON p.org_id = oi.org_id AND p.product_id = oi.product_id
				 WHERE oi.org_id = $1
				   AND o.status <> 'cancelled'
				 GROUP BY p.product_id, p.name
				 ORDER BY SUM(oi.quantity * oi.unit_price) DESC, p.name ASC`,
				[orgId],
			);

			return {
				comparison,
				anomalyType: "1NF & 2NF violations (mixed product groups and unsplit quantities)",
				flatDesignResult: flatRes.rows.map((r) => ({
					productCell: r.product_cell,
					flatRowCount: Number(r.row_count),
				})),
				normalizedDesignResult: normRes.rows.map((r) => ({
					productName: r.product_name,
					unitsSold: Number(r.units_sold),
					revenue: Number(r.revenue),
				})),
				explanation:
					"In staging.flat_sales, comma-separated cells such as 'Basmati Rice 25kg, Cooking Oil 5L' are counted as separate bogus products instead of crediting Basmati Rice and Cooking Oil. Splitting into 1NF atomic order_items and linking to products fixes the counts.",
			};
		}

		case "unorderable_products": {
			const flatRes = await client.query<{ count: string }>(
				`SELECT COUNT(*)::text AS count FROM staging.flat_sales WHERE product_name ILIKE '%Green Tea%'`,
			);

			const normRes = await client.query<{
				product_id: string;
				name: string;
				catalog_price: string;
			}>(
				`SELECT
					p.product_id,
					p.name,
					p.catalog_price::text
				 FROM products p
				 LEFT JOIN order_items oi
				   ON oi.org_id = p.org_id AND oi.product_id = p.product_id
				 WHERE p.org_id = $1
				   AND oi.product_id IS NULL
				 ORDER BY p.name ASC`,
				[orgId],
			);

			return {
				comparison,
				anomalyType: "Insert & delete anomalies (products cannot exist without an order)",
				flatDesignResult: [
					{
						greenTeaRowsInFlatTable: Number(flatRes.rows[0]?.count ?? "0"),
						reason:
							"Cannot insert a product without inventing a fake customer, order_ref, and order_date.",
					},
				],
				normalizedDesignResult: normRes.rows.map((r) => ({
					productId: r.product_id,
					name: r.name,
					catalogPrice: Number(r.catalog_price),
				})),
				explanation:
					"In staging.flat_sales, a new product like 'Green Tea 1kg' cannot exist without a sale (insert anomaly), and deleting Peshawar Depot's single row erases that customer completely (delete anomaly). Separate customers, categories, and products tables let entities exist independently.",
			};
		}
	}
}

export const OrderStatusSchema = z.enum(["paid", "pending", "cancelled"]);
export type OrderStatus = z.infer<typeof OrderStatusSchema>;

export const WritableOrderStatusSchema = z.enum(["paid", "pending"]);
export type WritableOrderStatus = z.infer<typeof WritableOrderStatusSchema>;

export const SummaryGroupBySchema = z.enum(["month", "product", "customer"]);
export type SummaryGroupBy = z.infer<typeof SummaryGroupBySchema>;

function isValidCalendarDate(value: string): boolean {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
		return false;
	}
	const [y, m, d] = value.split("-").map(Number);
	const parsed = new Date(Date.UTC(y, m - 1, d));
	return (
		parsed.getUTCFullYear() === y && parsed.getUTCMonth() + 1 === m && parsed.getUTCDate() === d
	);
}

export const IsoDateSchema = z
	.string()
	.refine(isValidCalendarDate, "Date must be a valid calendar date in YYYY-MM-DD format.");

interface OrderCursorPayload {
	orderDate: string;
	orderId: string;
}

function encodeOrderCursor(payload: OrderCursorPayload): string {
	const json = JSON.stringify(payload);
	const bytes = new TextEncoder().encode(json);
	let binary = "";
	for (const b of bytes) {
		binary += String.fromCharCode(b);
	}
	return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function decodeOrderCursor(cursor: string): OrderCursorPayload {
	try {
		const normalized = cursor.replace(/-/g, "+").replace(/_/g, "/");
		const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
		const binary = atob(padded);
		const bytes = new Uint8Array(binary.length);
		for (let i = 0; i < binary.length; i++) {
			bytes[i] = binary.charCodeAt(i);
		}
		const parsed = JSON.parse(new TextDecoder().decode(bytes)) as Partial<OrderCursorPayload>;
		if (
			typeof parsed.orderDate !== "string" ||
			!isValidCalendarDate(parsed.orderDate) ||
			typeof parsed.orderId !== "string" ||
			parsed.orderId.trim().length === 0
		) {
			throw new Error("Invalid cursor fields");
		}
		return { orderDate: parsed.orderDate, orderId: parsed.orderId };
	} catch {
		throw new Error("Invalid pagination cursor. Omit cursor to start from the first page.");
	}
}

export interface OrderSummaryRow {
	orderId: string;
	orderDate: string;
	status: string;
	customerId: string;
	customerName: string;
	city: string;
	lineCount: number;
	orderTotal: number;
}

export async function listOrders(
	client: Client,
	orgId: string,
	params: {
		customerId?: string;
		productId?: string;
		status?: OrderStatus;
		dateFrom?: string;
		dateTo?: string;
		limit: number;
		cursor?: string;
	},
): Promise<{
	orders: OrderSummaryRow[];
	hasMore: boolean;
	nextCursor: string | null;
	pageTotalValue: number;
}> {
	const conditions: string[] = [`o.org_id = $1`];
	const values: Array<string | number> = [orgId];

	if (params.customerId) {
		values.push(params.customerId);
		conditions.push(`o.customer_id = $${values.length}`);
	}
	if (params.status) {
		values.push(params.status);
		conditions.push(`o.status = $${values.length}`);
	}
	if (params.dateFrom) {
		values.push(params.dateFrom);
		conditions.push(`o.order_date >= $${values.length}::date`);
	}
	if (params.dateTo) {
		values.push(params.dateTo);
		conditions.push(`o.order_date <= $${values.length}::date`);
	}
	if (params.productId) {
		values.push(params.productId);
		conditions.push(
			`EXISTS (
				SELECT 1 FROM order_items oi_filter
				WHERE oi_filter.org_id = o.org_id
				  AND oi_filter.order_id = o.order_id
				  AND oi_filter.product_id = $${values.length}
			)`,
		);
	}
	if (params.cursor) {
		const decoded = decodeOrderCursor(params.cursor);
		values.push(decoded.orderDate);
		const dateParam = `$${values.length}::date`;
		values.push(decoded.orderId);
		const idParam = `$${values.length}`;
		conditions.push(
			`(o.order_date < ${dateParam} OR (o.order_date = ${dateParam} AND o.order_id < ${idParam}))`,
		);
	}

	values.push(params.limit + 1);
	const limitParam = `$${values.length}`;

	const res = await client.query<{
		order_id: string;
		order_date: string;
		status: string;
		customer_id: string;
		customer_name: string;
		city: string;
		line_count: string;
		order_total: string;
	}>(
		`SELECT
			o.order_id,
			TO_CHAR(o.order_date, 'YYYY-MM-DD') AS order_date,
			o.status,
			c.customer_id,
			c.name AS customer_name,
			c.city,
			COUNT(oi.line_no)::text AS line_count,
			COALESCE(SUM(oi.quantity * oi.unit_price), 0)::text AS order_total
		 FROM orders o
		 INNER JOIN customers c
		   ON c.org_id = o.org_id AND c.customer_id = o.customer_id
		 LEFT JOIN order_items oi
		   ON oi.org_id = o.org_id AND oi.order_id = o.order_id
		 WHERE ${conditions.join(" AND ")}
		 GROUP BY o.order_id, o.order_date, o.status, c.customer_id, c.name, c.city
		 ORDER BY o.order_date DESC, o.order_id DESC
		 LIMIT ${limitParam}`,
		values,
	);

	const hasMore = res.rows.length > params.limit;
	const pageRows = res.rows.slice(0, params.limit);
	const orders: OrderSummaryRow[] = pageRows.map((r) => ({
		orderId: r.order_id,
		orderDate: r.order_date,
		status: r.status,
		customerId: r.customer_id,
		customerName: r.customer_name,
		city: r.city,
		lineCount: Number(r.line_count),
		orderTotal: Number(r.order_total),
	}));

	const last = orders[orders.length - 1];
	const nextCursor =
		hasMore && last
			? encodeOrderCursor({ orderDate: last.orderDate, orderId: last.orderId })
			: null;

	const pageTotalValue = Number(orders.reduce((sum, o) => sum + o.orderTotal, 0).toFixed(2));
	return { orders, hasMore, nextCursor, pageTotalValue };
}

export async function getSalesSummary(
	client: Client,
	orgId: string,
	params: {
		groupBy: SummaryGroupBy;
		dateFrom?: string;
		dateTo?: string;
		includeCancelled: boolean;
		limit: number;
	},
): Promise<{
	groupBy: SummaryGroupBy;
	totals: { orderCount: number; unitsSold: number; revenue: number };
	rows: Array<Record<string, string | number>>;
}> {
	const conditions: string[] = [`o.org_id = $1`];
	const values: Array<string | number> = [orgId];

	if (!params.includeCancelled) {
		conditions.push(`o.status <> 'cancelled'`);
	}
	if (params.dateFrom) {
		values.push(params.dateFrom);
		conditions.push(`o.order_date >= $${values.length}::date`);
	}
	if (params.dateTo) {
		values.push(params.dateTo);
		conditions.push(`o.order_date <= $${values.length}::date`);
	}

	const whereClause = conditions.join(" AND ");

	const totalsRes = await client.query<{
		order_count: string;
		units_sold: string;
		revenue: string;
	}>(
		`SELECT
			COUNT(DISTINCT o.order_id)::text AS order_count,
			COALESCE(SUM(oi.quantity), 0)::text AS units_sold,
			COALESCE(SUM(oi.quantity * oi.unit_price), 0)::text AS revenue
		 FROM orders o
		 INNER JOIN order_items oi
		   ON oi.org_id = o.org_id AND oi.order_id = o.order_id
		 WHERE ${whereClause}`,
		values,
	);

	const totRow = totalsRes.rows[0];
	const totals = {
		orderCount: Number(totRow?.order_count ?? "0"),
		unitsSold: Number(totRow?.units_sold ?? "0"),
		revenue: Number(totRow?.revenue ?? "0"),
	};

	values.push(params.limit);
	const limitParam = `$${values.length}`;

	if (params.groupBy === "month") {
		const res = await client.query<{
			month: string;
			order_count: string;
			units_sold: string;
			revenue: string;
		}>(
			`SELECT
				TO_CHAR(DATE_TRUNC('month', o.order_date), 'YYYY-MM') AS month,
				COUNT(DISTINCT o.order_id)::text AS order_count,
				COALESCE(SUM(oi.quantity), 0)::text AS units_sold,
				COALESCE(SUM(oi.quantity * oi.unit_price), 0)::text AS revenue
			 FROM orders o
			 INNER JOIN order_items oi
			   ON oi.org_id = o.org_id AND oi.order_id = o.order_id
			 WHERE ${whereClause}
			 GROUP BY DATE_TRUNC('month', o.order_date)
			 ORDER BY month ASC
			 LIMIT ${limitParam}`,
			values,
		);
		return {
			groupBy: params.groupBy,
			totals,
			rows: res.rows.map((r) => ({
				month: r.month,
				orderCount: Number(r.order_count),
				unitsSold: Number(r.units_sold),
				revenue: Number(r.revenue),
			})),
		};
	}

	if (params.groupBy === "product") {
		const res = await client.query<{
			product_id: string;
			product_name: string;
			category_name: string;
			units_sold: string;
			revenue: string;
		}>(
			`SELECT
				p.product_id,
				p.name AS product_name,
				cat.name AS category_name,
				COALESCE(SUM(oi.quantity), 0)::text AS units_sold,
				COALESCE(SUM(oi.quantity * oi.unit_price), 0)::text AS revenue
			 FROM orders o
			 INNER JOIN order_items oi
			   ON oi.org_id = o.org_id AND oi.order_id = o.order_id
			 INNER JOIN products p
			   ON p.org_id = oi.org_id AND p.product_id = oi.product_id
			 INNER JOIN categories cat
			   ON cat.org_id = p.org_id AND cat.category_id = p.category_id
			 WHERE ${whereClause}
			 GROUP BY p.product_id, p.name, cat.name
			 ORDER BY SUM(oi.quantity * oi.unit_price) DESC, p.name ASC
			 LIMIT ${limitParam}`,
			values,
		);
		return {
			groupBy: params.groupBy,
			totals,
			rows: res.rows.map((r) => ({
				productId: r.product_id,
				productName: r.product_name,
				categoryName: r.category_name,
				unitsSold: Number(r.units_sold),
				revenue: Number(r.revenue),
			})),
		};
	}

	const res = await client.query<{
		customer_id: string;
		customer_name: string;
		city: string;
		order_count: string;
		units_sold: string;
		revenue: string;
	}>(
		`SELECT
			c.customer_id,
			c.name AS customer_name,
			c.city,
			COUNT(DISTINCT o.order_id)::text AS order_count,
			COALESCE(SUM(oi.quantity), 0)::text AS units_sold,
			COALESCE(SUM(oi.quantity * oi.unit_price), 0)::text AS revenue
		 FROM orders o
		 INNER JOIN customers c
		   ON c.org_id = o.org_id AND c.customer_id = o.customer_id
		 INNER JOIN order_items oi
		   ON oi.org_id = o.org_id AND oi.order_id = o.order_id
		 WHERE ${whereClause}
		 GROUP BY c.customer_id, c.name, c.city
		 ORDER BY SUM(oi.quantity * oi.unit_price) DESC, c.name ASC
		 LIMIT ${limitParam}`,
		values,
	);
	return {
		groupBy: params.groupBy,
		totals,
		rows: res.rows.map((r) => ({
			customerId: r.customer_id,
			customerName: r.customer_name,
			city: r.city,
			orderCount: Number(r.order_count),
			unitsSold: Number(r.units_sold),
			revenue: Number(r.revenue),
		})),
	};
}

export interface CreateOrderLineReceipt {
	lineNo: number;
	productId: string;
	productName: string;
	quantity: number;
	unitPrice: number;
	lineTotal: number;
}

export interface CreatedOrderReceipt {
	orderId: string;
	orderDate: string;
	status: WritableOrderStatus;
	customerId: string;
	customerName: string;
	city: string;
	lineCount: number;
	orderTotal: number;
	lines: CreateOrderLineReceipt[];
}

export type CreateOrderResult =
	| { ok: true; order: CreatedOrderReceipt }
	| { ok: false; error: string };

export async function createOrder(
	client: Client,
	orgId: string,
	params: {
		customerId: string;
		orderDate: string;
		status: WritableOrderStatus;
		items: Array<{ productId: string; quantity: number }>;
	},
): Promise<CreateOrderResult> {
	const seenProducts = new Set<string>();
	for (const item of params.items) {
		if (seenProducts.has(item.productId)) {
			return {
				ok: false,
				error: `Duplicate productId '${item.productId}' in items. Combine quantities into one line.`,
			};
		}
		seenProducts.add(item.productId);
	}

	const custRes = await client.query<{
		customer_id: string;
		name: string;
		city: string;
	}>(
		`SELECT customer_id, name, city
		 FROM customers
		 WHERE org_id = $1 AND customer_id = $2
		 LIMIT 1`,
		[orgId, params.customerId],
	);

	// Lesson 19.10: identical "not found" whether missing or belonging to another company.
	const customer = custRes.rows[0];
	if (!customer) {
		return { ok: false, error: `Customer '${params.customerId}' not found.` };
	}

	const productIds = params.items.map((i) => i.productId);
	const prodRes = await client.query<{
		product_id: string;
		name: string;
		catalog_price: string;
	}>(
		`SELECT product_id, name, catalog_price::text
		 FROM products
		 WHERE org_id = $1 AND product_id = ANY($2::text[])`,
		[orgId, productIds],
	);

	const productMap = new Map(
		prodRes.rows.map((p) => [
			p.product_id,
			{ name: p.name, catalogPrice: Number(p.catalog_price) },
		]),
	);

	for (const item of params.items) {
		if (!productMap.has(item.productId)) {
			return { ok: false, error: `Product '${item.productId}' not found.` };
		}
	}

	const orderId = `ORD-${Date.now().toString(36).toUpperCase()}-${crypto.randomUUID().slice(0, 6).toUpperCase()}`;

	await client.query(
		`INSERT INTO orders (org_id, order_id, customer_id, order_date, status)
		 VALUES ($1, $2, $3, $4::date, $5)`,
		[orgId, orderId, customer.customer_id, params.orderDate, params.status],
	);

	const lines: CreateOrderLineReceipt[] = [];
	let orderTotal = 0;

	for (let i = 0; i < params.items.length; i++) {
		const item = params.items[i];
		const lineNo = i + 1;
		const product = productMap.get(item.productId)!;
		const unitPrice = product.catalogPrice;
		const lineTotal = Number((unitPrice * item.quantity).toFixed(2));
		orderTotal = Number((orderTotal + lineTotal).toFixed(2));

		await client.query(
			`INSERT INTO order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
			 VALUES ($1, $2, $3, $4, $5, $6::numeric)`,
			[orgId, orderId, lineNo, item.productId, item.quantity, unitPrice.toFixed(2)],
		);

		lines.push({
			lineNo,
			productId: item.productId,
			productName: product.name,
			quantity: item.quantity,
			unitPrice,
			lineTotal,
		});
	}

	return {
		ok: true,
		order: {
			orderId,
			orderDate: params.orderDate,
			status: params.status,
			customerId: customer.customer_id,
			customerName: customer.name,
			city: customer.city,
			lineCount: lines.length,
			orderTotal,
			lines,
		},
	};
}
