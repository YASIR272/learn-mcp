import { expect, it } from "vite-plus/test";
import salesQueriesSource from "../src/sales-queries.ts?raw";
import salesToolsSource from "../src/sales-tools.ts?raw";

const BUSINESS_TABLES = ["categories", "customers", "products", "orders", "order_items"] as const;

function extractClientQueryBlocks(
	source: string,
): Array<{ index: number; sql: string; context: string }> {
	const results: Array<{ index: number; sql: string; context: string }> = [];
	const regex = /client\.query(?:<[\s\S]*?>)?\(\s*`([\s\S]*?)`/g;
	for (const match of source.matchAll(regex)) {
		const sql = match[1] ?? "";
		const idx = match.index ?? 0;
		const fnStart = source.lastIndexOf("export async function", idx);
		const context = source.slice(fnStart >= 0 ? fnStart : Math.max(0, idx - 4000), idx);
		results.push({ index: idx, sql, context });
	}
	return results;
}

function touchesBusinessTable(sql: string): boolean {
	// Skip information_schema metadata queries and pure staging.* queries.
	const normalized = sql.toLowerCase();
	if (normalized.includes("information_schema.")) {
		return false;
	}
	return BUSINESS_TABLES.some((table) => {
		const pattern = new RegExp(`\\b(from|join|into|update)\\s+${table}\\b`, "i");
		return pattern.test(sql);
	});
}

it("requires every business-table query in sales-queries.ts to filter by org_id (defense in depth behind RLS)", () => {
	const queries = extractClientQueryBlocks(salesQueriesSource);
	const businessQueries = queries.filter((q) => touchesBusinessTable(q.sql));
	expect(businessQueries.length).toBeGreaterThanOrEqual(15);

	for (const q of businessQueries) {
		const isInsert = /^\s*INSERT\s+INTO\s+/i.test(q.sql);
		if (isInsert) {
			expect(q.sql, `INSERT missing org_id column:\n${q.sql}`).toMatch(/\borg_id\b/i);
			continue;
		}

		// Either the SQL itself has WHERE ... org_id = $1, or it interpolates ${whereClause} / ${conditions.join(...)}
		// built immediately above with an explicit org_id = $1 filter.
		const hasDirectWhereOrgId = /WHERE[\s\S]*\borg_id\s*=\s*\$\d+/i.test(q.sql);
		const usesWhereBuilder =
			q.sql.includes("${whereClause}") || q.sql.includes('${conditions.join(" AND ")}');
		const builderHasOrgId =
			usesWhereBuilder &&
			/conditions(?::\s*string\[\])?\s*=\s*\[\s*`[a-z_]+\.org_id\s*=\s*\$1`/i.test(q.context);

		expect(
			hasDirectWhereOrgId || builderHasOrgId,
			`Business query is missing an explicit org_id filter in WHERE:\n${q.sql}`,
		).toBe(true);
	}
});

it("ensures every tool in sales-tools.ts runs through forTenant and never calls withPgClient directly", () => {
	expect(salesToolsSource).toContain("forTenant(");
	expect(salesToolsSource).not.toContain("withPgClient(");
});
