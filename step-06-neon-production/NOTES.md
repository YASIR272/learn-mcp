Live MCP URL: https://learn-mcp-step-06.yasir-elitetrading.workers.dev/mcp

# Step 06: Production Data Tools on Neon — Hyperdrive, Writes & Row-Level Security

## What Was Built

- **Worker & Auth (`learn-mcp-step-06`, `compatibilityDate: "2026-12-17"` UTC):** Deployed on Cloudflare Workers with Better Auth (`mcp()`, `cimd()`, `jwt()`, `organization()`) backed by its own D1 database `learn-mcp-step-06-auth` (`663b0469-3253-43b5-9d5d-f5f2c0feaaf5`).
- **Neon Branches (`jolly-queen-63283937`):**
  - `step-06` (production branch, branched from `step-05`, direct host `ep-plain-tree-bi5e9fp0.c-5.ap-southeast-1.aws.neon.tech`)
  - `step-06-dev` (local dev branch, branched from `step-06`)
  - `test` (automated test branch for Vitest in `workerd`)
- **Cloudflare Hyperdrive (`learn-mcp-step-06-db`, ID `9a5f5edc8cb541f7b0009066ea425763`):**
  - Bound as `env.HYPERDRIVE` in `cloudflare.config.ts` (reading local `.dev.vars` connection string only during local dev/tests; no password in config).
  - **Query caching disabled (`caching: { disabled: true }`):** Hyperdrive's query cache keys on SQL text, not on `set_config('app.tenant_id', ...)` inside a transaction, so enabled caching could serve Company A's cached query result to Company B.
  - Confirmed live traffic uses Hyperdrive: `GET https://learn-mcp-step-06.yasir-elitetrading.workers.dev/` returns `"databaseBinding": "hyperdrive"`, and `cf workers secrets list --worker learn-mcp-step-06` shows only `BETTER_AUTH_SECRET` (no `DATABASE_URL` secret on the deployed Worker).
- **Two Roles & Least Privilege (`005_least_privilege_and_rls.sql`, `006_grant_set_role_connector.sql`):**
  - `neondb_owner`: runs numbered SQL migrations and `scripts/seed.ts`.
  - `stockroom_connector`: created via SQL migration with `LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS` (never via the Neon Console/API, which adds roles to `neon_superuser` with `BYPASSRLS`). Can `SELECT, INSERT, UPDATE, DELETE` on business tables and `SELECT` on `staging.flat_sales` / `staging.sales_1nf`, but cannot run DDL, touch `schema_migrations`, or `TRUNCATE`.
- **Forced Row-Level Security & `forTenant` (`src/db.ts`):**
  - `ENABLE` and `FORCE ROW LEVEL SECURITY` on all 5 business tables (`categories`, `customers`, `products`, `orders`, `order_items`), with policies applying to **all roles** using `USING (org_id = NULLIF(current_setting('app.tenant_id', true), ''))` and matching `WITH CHECK`.
  - `forTenant(connectionString, orgId, fn)` opens a transaction, sets `SELECT set_config('app.tenant_id', $1, true)` from the verified token's `orgId` only, runs the tool's queries, and commits/rolls back so pooled Hyperdrive connections never leak tenant state across requests.
  - `seedCompanyFromDemo` sets `app.tenant_id` to `org_demo_stockroom` when reading demo rows and switches to `targetOrgId` before inserting, obeying `FORCE ROW LEVEL SECURITY`.
- **Lesson 19.10 Gap Closures:**
  - `org_id` in every primary key and composite foreign key.
  - Identical `"Customer '<id>' not found."` and `"Product '<id>' not found."` errors whether an ID is missing or belongs to another company.
  - `REVOKE TRUNCATE` on all 5 business tables from `PUBLIC`, `stockroom_connector`, and the table owner.
  - `REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public` from `PUBLIC` and `stockroom_connector` (no `SECURITY DEFINER` or non-`security_invoker` views exposed).
  - Hyperdrive query caching turned off.
  - Sanitized tool errors and logs (`sanitizeToolError` logs only error name/code, never rows or connection strings).
- **Production Tools (`src/sales-tools.ts`, `src/sales-queries.ts`):**
  - `list_orders` (read-only): filters (`customerId`, `productId`, `status`, `dateFrom`, `dateTo`) + keyset `cursor` pagination (`limit` 1–25, default 10) returning `nextCursor`, `hasMore`, and `pageTotalValue`.
  - `get_sales_summary` (read-only): compact totals (`orderCount`, `unitsSold`, `revenue`) grouped by `month`, `product`, or `customer`.
  - `create_order` (write): strict Zod 4 validation (`z.object`), creates `orders` header + `order_items` lines in one `forTenant` transaction, copies current `products.catalog_price` into `order_items.unit_price`, and rolls back completely if any check or insert fails.

## Data Matrix, Query Check & Planted Bug Verification

We verified two complementary test layers against the real Neon `test` branch inside `workerd`:
1. **Data Matrix & Least-Privilege Suite (`test/index.test.ts`):**
   - Verifies `rolbypassrls = false` on `stockroom_connector`, `ENABLE` + `FORCE ROW LEVEL SECURITY` on all 5 business tables, `TRUNCATE` rejected for both owner and connector, `DDL` rejected for connector, and transaction-local `set_config` resetting to `null` after `COMMIT`.
   - Exercises `list_orders` keyset pagination (all 25 seeded orders across 3 pages with zero overlap), `get_sales_summary` (`month`, `product`, `customer`), transactional `create_order` (`$183.00` copying current `$45.00` and `$31.00` catalog prices), rollback leaving 0 orphan orders on missing product, and identical `"not found"` errors across tenants.
   - Runs a table-level matrix as `stockroom_connector` both as another company (`bob.orgId`) and outside `forTenant` (`app.tenant_id` unset) trying `SELECT`, `INSERT`, `UPDATE`, and `DELETE` across all 5 business tables.
2. **Query Guard (`test/query-guard.test.ts`):**
   - Verifies every business-table query in `src/sales-queries.ts` explicitly filters by `org_id` in `WHERE` (or inserts `org_id`), and every tool in `src/sales-tools.ts` goes through `forTenant(...)` without calling `withPgClient(...)`.

### Which Check Catches Which Planted Bug

| Planted Bug | Caught By | Observed Failure & Why |
| --- | --- | --- |
| **1. Weak policy `WITH CHECK (true)` on `orders`** | **Data Matrix (`test/index.test.ts`)** | `INSERT INTO orders` for Alice's `orgId` while acting as Bob resolved with `rowCount: 1` instead of throwing an RLS `WITH CHECK` error (`42501`). |
| **2. Tool query outside `forTenant` (`withPgClient` in `list_orders`)** | **Query Guard (`test/query-guard.test.ts`) & Data Matrix** | `query-guard.test.ts` immediately failed on `withPgClient(` in `src/sales-tools.ts`; and under `stockroom_connector` with no `app.tenant_id` set, the Data Matrix verifies queries fail closed (`0` rows, writes blocked). |
| **3. Tool query missing `org_id` in `WHERE` (`listOrders`)** | **Query Guard (`test/query-guard.test.ts`)** | Under `stockroom_connector` (`NOBYPASSRLS`) + `FORCE RLS`, Postgres itself still hides other companies' rows so the Data Matrix alone cannot catch a forgotten `WHERE org_id = $1`; `query-guard.test.ts` failed immediately (`Business query is missing an explicit org_id filter in WHERE`). |

All three planted bugs were removed after verification, and the clean suite passes (`vp check`: 0 errors, 0 warnings; `vp test run`: 6/6 passed across 2 test files).

## Client Testing & Screenshots

- **Claude (`claude.png`, `claude-2.png`, `claude-3.png`):** Connected to `https://learn-mcp-step-06.yasir-elitetrading.workers.dev/mcp` via OAuth (`org_2f473df3e83d4086`), paged through `list_orders` (`ORD-1025`..`ORD-1021`, then `nextCursor` -> `ORD-1020`..`ORD-1016`), ran `get_sales_summary` by month (`24` orders, `234` units, `$5,641.00`), and created paid order `ORD-MXSEHQ09-C1EB72` (`$90.00` for `cust_orders`, 2x `prod_basmati_rice_25kg` @ `$45.00`).
- **ChatGPT (`chatgpt.png`, `chat-gpt.png`–`chat-gpt-3.png`):** Connected via OAuth to the same workspace (`org_2f473df3e83d4086`), saw the order just created in Claude at the top of `list_orders` page 1 (`ORD-MXSEHQ09-C1EB72`), paged with `nextCursor` to page 2 (`ORD-1021`..`ORD-1017`), and created paid order `ORD-MXSEKZNN-30B14B` (`$31.00` for `cust_orders`, 1x `prod_green_tea_1kg` @ `$31.00`).

## How to Run, Migrate, Seed, Test, and Deploy

```bash
cd step-06-neon-production
npm install
node scripts/migrate.ts
node scripts/seed.ts -- --org <your-org-id>
npx cf workers types
npx vp check
npx vp test run
npx cf deploy
```

## Reflection

Learned: How Cloudflare Hyperdrive pools short-lived Worker connections (and why its query cache must stay off for RLS), why Neon's console-created roles (`neondb_owner` / `neon_superuser`) carry `BYPASSRLS` so a SQL-created `NOBYPASSRLS` connector role + `FORCE ROW LEVEL SECURITY` + transaction-local `set_config('app.tenant_id', $1, true)` are all needed together, and why a data matrix catches RLS/policy bugs while a query-level guard catches missing `WHERE org_id` filters.
Hard: Debugging why `neondb_owner` still saw rows when `app.tenant_id` was null (proving `BYPASSRLS` overrides `FORCE RLS`), fixing PowerShell 5.1 JSON quoting for `cf hyperdrive create --body`, and making sure `seed.ts` targeted the `step-06` production Neon branch rather than falling back to `.dev.vars` (`step-06-dev`).
Next on my own: Designing Step 07's multi-tenant architecture (`TENANCY.md`, shared+RLS vs dedicated enterprise Neon database behind a tenant router, DB membership/role re-checks per call, and cross-tenant suites).
