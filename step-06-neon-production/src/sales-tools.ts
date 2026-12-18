import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant } from "./db.ts";
import {
	BusinessQuestionSchema,
	createOrder,
	DesignComparisonSchema,
	fetchSchemaDescription,
	getSalesSummary,
	IsoDateSchema,
	listOrders,
	OrderStatusSchema,
	runBusinessQuestion,
	runDesignComparison,
	SummaryGroupBySchema,
	WritableOrderStatusSchema,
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

/**
 * Lesson 19.10: Never expose database rows, constraint details, or connection strings in tool errors or logs.
 */
function sanitizeToolError(err: unknown, action: string): string {
	if (err instanceof Error) {
		if (err.message.startsWith("Invalid pagination cursor")) {
			return err.message;
		}
		const pgCode = (err as Error & { code?: string }).code;
		console.error(`Tool error during ${action}:`, err.name, pgCode ?? "no-code");
	} else {
		console.error(`Tool error during ${action}: unknown`);
	}
	return `Could not ${action}. Verify your inputs and try again.`;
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

const ListOrdersInputSchema = z.object({
	customerId: z
		.string()
		.min(1)
		.max(120)
		.optional()
		.describe("Optional customer ID filter (e.g. 'cust_orders')."),
	productId: z
		.string()
		.min(1)
		.max(120)
		.optional()
		.describe("Optional product ID filter to find orders containing that product."),
	status: OrderStatusSchema.optional().describe(
		"Optional order status filter ('paid', 'pending', or 'cancelled').",
	),
	dateFrom: IsoDateSchema.optional().describe(
		"Optional inclusive start date filter in YYYY-MM-DD format.",
	),
	dateTo: IsoDateSchema.optional().describe(
		"Optional inclusive end date filter in YYYY-MM-DD format.",
	),
	limit: z
		.number()
		.int()
		.min(1)
		.max(25)
		.default(10)
		.describe("Page size (1 to 25 orders, default 10)."),
	cursor: z
		.string()
		.min(1)
		.max(512)
		.optional()
		.describe("Opaque pagination cursor returned as nextCursor by a previous list_orders call."),
});

const ListOrdersOutputSchema = z.object({
	orgId: z.string(),
	orders: z.array(
		z.object({
			orderId: z.string(),
			orderDate: z.string(),
			status: z.string(),
			customerId: z.string(),
			customerName: z.string(),
			city: z.string(),
			lineCount: z.number(),
			orderTotal: z.number(),
		}),
	),
	hasMore: z.boolean(),
	nextCursor: z.string().nullable(),
	pageTotalValue: z.number(),
});

const GetSalesSummaryInputSchema = z.object({
	groupBy: SummaryGroupBySchema.default("month").describe(
		"Dimension to group sales totals by: 'month', 'product', or 'customer'.",
	),
	dateFrom: IsoDateSchema.optional().describe(
		"Optional inclusive start date in YYYY-MM-DD format.",
	),
	dateTo: IsoDateSchema.optional().describe("Optional inclusive end date in YYYY-MM-DD format."),
	includeCancelled: z
		.boolean()
		.default(false)
		.describe("Set true to include cancelled orders in totals (default false)."),
	limit: z
		.number()
		.int()
		.min(1)
		.max(25)
		.default(12)
		.describe("Maximum number of summary groups to return (1 to 25, default 12)."),
});

const GetSalesSummaryOutputSchema = z.object({
	orgId: z.string(),
	groupBy: SummaryGroupBySchema,
	totals: z.object({
		orderCount: z.number(),
		unitsSold: z.number(),
		revenue: z.number(),
	}),
	rows: z.array(z.record(z.string(), z.union([z.string(), z.number()]))),
});

const CreateOrderInputSchema = z.object({
	customerId: z
		.string()
		.min(1)
		.max(120)
		.describe("Existing customer ID in your company (e.g. 'cust_orders')."),
	orderDate: IsoDateSchema.optional().describe(
		"Order date in YYYY-MM-DD format. Defaults to today's UTC date when omitted.",
	),
	status: WritableOrderStatusSchema.default("pending").describe(
		"Initial order status: 'pending' (default) or 'paid'.",
	),
	items: z
		.array(
			z.object({
				productId: z.string().min(1).max(120).describe("Existing product ID in your catalog."),
				quantity: z.number().int().min(1).max(10000).describe("Positive integer quantity."),
			}),
		)
		.min(1)
		.max(50)
		.describe("One or more distinct product line items to include in the order."),
});

const CreateOrderOutputSchema = z.object({
	orgId: z.string(),
	orderId: z.string(),
	orderDate: z.string(),
	status: WritableOrderStatusSchema,
	customerId: z.string(),
	customerName: z.string(),
	city: z.string(),
	lineCount: z.number(),
	orderTotal: z.number(),
	lines: z.array(
		z.object({
			lineNo: z.number(),
			productId: z.string(),
			productName: z.string(),
			quantity: z.number(),
			unitPrice: z.number(),
			lineTotal: z.number(),
		}),
	),
});

export function registerSalesTools(server: McpServer, getContext: () => SalesToolContext): void {
	server.registerTool(
		"describe_schema",
		{
			title: "Describe Sales Schema",
			description:
				"Inspect the Neon Postgres sales tables, columns, primary keys, foreign keys, and your company's current row counts.",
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
				return toolError("Sales database is not configured for this server.");
			}

			try {
				const tables = await forTenant(databaseUrl, orgId, (client) =>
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
				return toolError(sanitizeToolError(err, "inspect sales schema"));
			}
		},
	);

	server.registerTool(
		"answer_business_question",
		{
			title: "Answer Sales Question",
			description:
				"Answer one of ten fixed, parameterized Stockroom sales questions scoped to the signed-in user's company.",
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
				return toolError("Sales database is not configured for this server.");
			}

			try {
				const result = await forTenant(databaseUrl, orgId, (client) =>
					runBusinessQuestion(client, orgId, question, limit),
				);

				const header = !result.hasCompanyData
					? `No sales data has been seeded for company ${orgId} yet.`
					: `Result for '${question}' (company ${orgId}):`;

				return {
					content: [{ type: "text", text: `${header}\n${result.summary}` }],
					structuredContent: {
						orgId,
						question,
						hasCompanyData: result.hasCompanyData,
						rows: result.rows,
					},
				};
			} catch (err) {
				return toolError(sanitizeToolError(err, `run business question '${question}'`));
			}
		},
	);

	server.registerTool(
		"compare_designs",
		{
			title: "Compare Flat vs 3NF Designs",
			description:
				"Compare staging.flat_sales against the normalized 3NF tables to demonstrate update, insert, delete, 1NF, and 2NF anomalies.",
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
				return toolError("Sales database is not configured for this server.");
			}

			try {
				const result = await forTenant(databaseUrl, orgId, (client) =>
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
					structuredContent: { orgId, ...result },
				};
			} catch (err) {
				return toolError(sanitizeToolError(err, `compare designs for '${comparison}'`));
			}
		},
	);

	server.registerTool(
		"list_orders",
		{
			title: "List Orders (Paginated)",
			description:
				"List Stockroom orders for your signed-in company with optional filters (customerId, productId, status, dateFrom, dateTo) and keyset cursor pagination. Keeps page size small (max 25) and returns nextCursor when more orders exist.",
			inputSchema: ListOrdersInputSchema,
			outputSchema: ListOrdersOutputSchema,
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
		},
		async ({ customerId, productId, status, dateFrom, dateTo, limit, cursor }) => {
			if (dateFrom && dateTo && dateFrom > dateTo) {
				return toolError(
					`Invalid date range: dateFrom (${dateFrom}) must be on or before dateTo (${dateTo}).`,
				);
			}
			const { orgId, databaseUrl } = getContext();
			if (!databaseUrl) {
				return toolError("Sales database is not configured for this server.");
			}

			try {
				const result = await forTenant(databaseUrl, orgId, (client) =>
					listOrders(client, orgId, {
						customerId,
						productId,
						status,
						dateFrom,
						dateTo,
						limit,
						cursor,
					}),
				);

				const lines =
					result.orders.length === 0
						? ["No matching orders found for your company."]
						: [
								`Showing ${result.orders.length} order(s) (page total $${result.pageTotalValue.toFixed(2)}):`,
								...result.orders.map(
									(o) =>
										`- ${o.orderId} | ${o.orderDate} | ${o.status} | ${o.customerName} (${o.customerId}, ${o.city}) | ${o.lineCount} lines | $${o.orderTotal.toFixed(2)}`,
								),
								result.hasMore && result.nextCursor
									? `More orders available. Pass cursor="${result.nextCursor}" for the next page.`
									: "End of matching orders.",
							];

				return {
					content: [{ type: "text", text: lines.join("\n") }],
					structuredContent: {
						orgId,
						...result,
					},
				};
			} catch (err) {
				return toolError(sanitizeToolError(err, "list orders"));
			}
		},
	);

	server.registerTool(
		"get_sales_summary",
		{
			title: "Get Sales Summary",
			description:
				"Return compact Stockroom sales totals grouped by month, product, or customer for your signed-in company, with optional date range filtering.",
			inputSchema: GetSalesSummaryInputSchema,
			outputSchema: GetSalesSummaryOutputSchema,
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
		},
		async ({ groupBy, dateFrom, dateTo, includeCancelled, limit }) => {
			if (dateFrom && dateTo && dateFrom > dateTo) {
				return toolError(
					`Invalid date range: dateFrom (${dateFrom}) must be on or before dateTo (${dateTo}).`,
				);
			}
			const { orgId, databaseUrl } = getContext();
			if (!databaseUrl) {
				return toolError("Sales database is not configured for this server.");
			}

			try {
				const result = await forTenant(databaseUrl, orgId, (client) =>
					getSalesSummary(client, orgId, {
						groupBy,
						dateFrom,
						dateTo,
						includeCancelled,
						limit,
					}),
				);

				const header = `Sales summary by ${result.groupBy} — ${result.totals.orderCount} orders, ${result.totals.unitsSold} units, $${result.totals.revenue.toFixed(2)} total revenue:`;
				const detailLines = result.rows.map((r) => {
					if (result.groupBy === "month") {
						return `- ${r.month}: $${Number(r.revenue).toFixed(2)} (${r.orderCount} orders, ${r.unitsSold} units)`;
					}
					if (result.groupBy === "product") {
						return `- ${r.productName} (${r.productId}, ${r.categoryName}): $${Number(r.revenue).toFixed(2)} (${r.unitsSold} units)`;
					}
					return `- ${r.customerName} (${r.customerId}, ${r.city}): $${Number(r.revenue).toFixed(2)} (${r.orderCount} orders, ${r.unitsSold} units)`;
				});

				return {
					content: [
						{
							type: "text",
							text:
								detailLines.length > 0
									? `${header}\n${detailLines.join("\n")}`
									: "No matching sales found for your company.",
						},
					],
					structuredContent: {
						orgId,
						...result,
					},
				};
			} catch (err) {
				return toolError(sanitizeToolError(err, "compute sales summary"));
			}
		},
	);

	server.registerTool(
		"create_order",
		{
			title: "Create Order",
			description:
				"Create a new Stockroom order and all of its order_items in a single database transaction scoped to your signed-in company. Copies each product's current catalog_price into unit_price and rolls back everything if any validation or insert fails.",
			inputSchema: CreateOrderInputSchema,
			outputSchema: CreateOrderOutputSchema,
			annotations: {
				readOnlyHint: false,
				destructiveHint: false,
				idempotentHint: false,
				openWorldHint: false,
			},
		},
		async ({ customerId, orderDate, status, items }) => {
			const { orgId, databaseUrl } = getContext();
			if (!databaseUrl) {
				return toolError("Sales database is not configured for this server.");
			}

			const effectiveDate = orderDate ?? new Date().toISOString().slice(0, 10);

			try {
				const result = await forTenant(databaseUrl, orgId, (client) =>
					createOrder(client, orgId, {
						customerId,
						orderDate: effectiveDate,
						status,
						items,
					}),
				);

				if (!result.ok) {
					return toolError(result.error);
				}

				const o = result.order;
				const textLines = [
					`Created order ${o.orderId} (${o.orderDate}, status: ${o.status}) for ${o.customerName} (${o.customerId}, ${o.city}).`,
					`Total: $${o.orderTotal.toFixed(2)} across ${o.lineCount} line(s):`,
					...o.lines.map(
						(l) =>
							`- Line ${l.lineNo}: ${l.productName} (${l.productId}) x${l.quantity} @ $${l.unitPrice.toFixed(2)} = $${l.lineTotal.toFixed(2)}`,
					),
				];

				return {
					content: [{ type: "text", text: textLines.join("\n") }],
					structuredContent: {
						orgId,
						...o,
					},
				};
			} catch (err) {
				return toolError(sanitizeToolError(err, "create order"));
			}
		},
	);
}
