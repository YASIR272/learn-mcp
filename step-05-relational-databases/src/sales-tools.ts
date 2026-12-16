import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { withPgClient } from "./db.ts";
import {
	BusinessQuestionSchema,
	DesignComparisonSchema,
	fetchSchemaDescription,
	runBusinessQuestion,
	runDesignComparison,
} from "./sales-queries.ts";

export interface SalesToolContext {
	orgId: string;
	databaseUrl?: string;
}

function toolError(message: string) {
	return {
		isError: true as const,
		content: [{ type: "text" as const, text: message }],
	};
}

const DescribeSchemaInputSchema = z.object({
	includeStaging: z
		.boolean()
		.default(false)
		.describe(
			"Set true to include the unnormalized staging.flat_sales and staging.sales_1nf tables alongside the normalized 3NF tables.",
		),
});

const DescribeSchemaOutputSchema = z.object({
	orgId: z.string(),
	tables: z.array(
		z.object({
			schema: z.string(),
			table: z.string(),
			primaryKey: z.array(z.string()),
			foreignKeys: z.array(
				z.object({
					constraintName: z.string(),
					columns: z.array(z.string()),
					referencesTable: z.string(),
					referencesColumns: z.array(z.string()),
				}),
			),
			columns: z.array(
				z.object({
					name: z.string(),
					dataType: z.string(),
					nullable: z.boolean(),
				}),
			),
			companyRowCount: z.number().nullable(),
		}),
	),
});

const AnswerBusinessQuestionInputSchema = z.object({
	question: BusinessQuestionSchema.describe(
		"Which named business question to answer using a fixed, parameterized SQL query scoped to your company.",
	),
	limit: z
		.number()
		.int()
		.min(1)
		.max(25)
		.default(10)
		.describe("Maximum number of ranked rows to return (1 to 25, default 10)."),
});

const RowRecordSchema = z.record(
	z.string(),
	z.union([z.string(), z.number(), z.boolean(), z.null()]),
);

const AnswerBusinessQuestionOutputSchema = z.object({
	orgId: z.string(),
	question: BusinessQuestionSchema,
	hasCompanyData: z.boolean(),
	rows: z.array(RowRecordSchema),
});

const CompareDesignsInputSchema = z.object({
	comparison: DesignComparisonSchema.default("customer_cities").describe(
		"Which comparison to run between staging.flat_sales and the normalized 3NF tables: 'customer_cities' (update anomaly), 'monthly_revenue' (1NF multi-value cells), 'top_products' (1NF/2NF grouping bug), or 'unorderable_products' (insert/delete anomalies).",
	),
});

const CompareDesignsOutputSchema = z.object({
	orgId: z.string(),
	comparison: DesignComparisonSchema,
	anomalyType: z.string(),
	flatDesignResult: z.array(RowRecordSchema),
	normalizedDesignResult: z.array(RowRecordSchema),
	explanation: z.string(),
});

export function registerSalesTools(server: McpServer, getContext: () => SalesToolContext): void {
	server.registerTool(
		"describe_schema",
		{
			title: "Describe Sales Schema",
			description:
				"Inspect the Neon Postgres sales tables, columns, primary keys, foreign keys, and your company's current row counts. Use this when the user asks how the database is designed, how tables relate, or why normal forms (1NF, 2NF, 3NF) and unit_price copies exist.",
			inputSchema: DescribeSchemaInputSchema,
			outputSchema: DescribeSchemaOutputSchema,
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
		},
		async ({ includeStaging }) => {
			const { orgId, databaseUrl } = getContext();
			if (!databaseUrl) {
				return toolError(
					"Neon Postgres is not configured: DATABASE_URL is missing. Add DATABASE_URL to .dev.vars locally or as a Worker secret before querying sales data.",
				);
			}

			try {
				const tables = await withPgClient(databaseUrl, (client) =>
					fetchSchemaDescription(client, orgId, includeStaging),
				);

				const lines = tables.map((t) => {
					const pk = t.primaryKey.length > 0 ? `PK(${t.primaryKey.join(", ")})` : "no PK";
					const fks =
						t.foreignKeys.length > 0
							? ` | FKs: ${t.foreignKeys
									.map(
										(f) =>
											`(${f.columns.join(", ")}) -> ${f.referencesTable}(${f.referencesColumns.join(", ")})`,
									)
									.join("; ")}`
							: "";
					const countStr =
						t.companyRowCount !== null ? ` [${t.companyRowCount} rows for company]` : "";
					const colList = t.columns.map((c) => `${c.name}: ${c.dataType}`).join(", ");
					return `- ${t.schema}.${t.table}${countStr} — ${pk}${fks}\n  Columns: ${colList}`;
				});

				return {
					content: [
						{
							type: "text",
							text: `Sales database schema for company ${orgId}:\n${lines.join("\n")}`,
						},
					],
					structuredContent: { orgId, tables },
				};
			} catch (err) {
				const message = err instanceof Error ? err.message : String(err);
				return toolError(`Could not inspect sales schema: ${message}`);
			}
		},
	);

	server.registerTool(
		"answer_business_question",
		{
			title: "Answer Sales Question",
			description:
				"Answer one of ten fixed, parameterized Stockroom sales questions (monthly_revenue, top_products, best_customers, revenue_by_category, revenue_by_city, order_status_breakdown, average_order_value, repeat_customers, products_never_ordered, recent_orders) scoped strictly to the signed-in user's company. Never writes or accepts arbitrary SQL.",
			inputSchema: AnswerBusinessQuestionInputSchema,
			outputSchema: AnswerBusinessQuestionOutputSchema,
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
		},
		async ({ question, limit }) => {
			const { orgId, databaseUrl } = getContext();
			if (!databaseUrl) {
				return toolError(
					"Neon Postgres is not configured: DATABASE_URL is missing. Add DATABASE_URL to .dev.vars locally or as a Worker secret.",
				);
			}

			try {
				const result = await withPgClient(databaseUrl, (client) =>
					runBusinessQuestion(client, orgId, question, limit),
				);

				const header = !result.hasCompanyData
					? `No sales data has been seeded for company ${orgId} yet. Run 'npm run db:seed -- --org ${orgId}' to copy demo sales into your company.`
					: `Result for '${question}' (company ${orgId}):`;

				return {
					content: [
						{
							type: "text",
							text: `${header}\n${result.summary}`,
						},
					],
					structuredContent: {
						orgId,
						question,
						hasCompanyData: result.hasCompanyData,
						rows: result.rows,
					},
				};
			} catch (err) {
				const message = err instanceof Error ? err.message : String(err);
				return toolError(`Could not run business question '${question}': ${message}`);
			}
		},
	);

	server.registerTool(
		"compare_designs",
		{
			title: "Compare Flat vs 3NF Designs",
			description:
				"Compare the unnormalized staging.flat_sales spreadsheet against the normalized 3NF tables (customers, categories, products, orders, order_items) to demonstrate update, insert, delete, 1NF, and 2NF anomalies. Use this when the user asks why the old spreadsheet gave contradictory cities, wrong totals, or lost records.",
			inputSchema: CompareDesignsInputSchema,
			outputSchema: CompareDesignsOutputSchema,
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
		},
		async ({ comparison }) => {
			const { orgId, databaseUrl } = getContext();
			if (!databaseUrl) {
				return toolError(
					"Neon Postgres is not configured: DATABASE_URL is missing. Add DATABASE_URL to .dev.vars locally or as a Worker secret.",
				);
			}

			try {
				const result = await withPgClient(databaseUrl, (client) =>
					runDesignComparison(client, orgId, comparison),
				);

				const text = [
					`Comparison: ${result.comparison} — ${result.anomalyType}`,
					`Why normalization fixes this: ${result.explanation}`,
					`Flat spreadsheet rows (${result.flatDesignResult.length}): ${JSON.stringify(result.flatDesignResult.slice(0, 8))}`,
					`Normalized 3NF rows for ${orgId} (${result.normalizedDesignResult.length}): ${JSON.stringify(result.normalizedDesignResult.slice(0, 8))}`,
				].join("\n\n");

				return {
					content: [{ type: "text", text }],
					structuredContent: {
						orgId,
						...result,
					},
				};
			} catch (err) {
				const message = err instanceof Error ? err.message : String(err);
				return toolError(`Could not compare designs for '${comparison}': ${message}`);
			}
		},
	);
}
