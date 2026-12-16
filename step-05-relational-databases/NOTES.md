Live MCP URL: https://learn-mcp-step-05.yasir-elitetrading.workers.dev/mcp

# Step 05: Relational Databases and Normal Forms with Neon — Stockroom Sales Server

## What Was Built

- **Worker:** `learn-mcp-step-05` (`compatibilityDate: "2026-12-14"` UTC), keeping Better Auth + Cloudflare D1 (`learn-mcp-step-05-auth`) strictly for sign-in, companies, and roles.
- **Business Database (Neon Serverless Postgres):** Connected from the Worker using `node-postgres` (`pg.Client`) with an attached `error` listener (`src/db.ts`), `DATABASE_URL` stored in `.dev.vars` locally and Cloudflare Worker secrets in production.
- **Numbered SQL Migrations (`db/migrations/`):** Applied in order by `scripts/migrate.ts` (`npm run db:migrate`) and tracked in `schema_migrations`.
- **Read-Only Sales Tools (`src/sales-tools.ts`, `src/sales-queries.ts`):**
  - `describe_schema`: Inspects normalized 3NF tables, columns, primary keys, foreign keys, and company row counts (with optional `staging` comparison).
  - `answer_business_question`: Runs one of 10 fixed, parameterized, company-scoped SQL queries (`monthly_revenue`, `top_products`, `best_customers`, `revenue_by_category`, `revenue_by_city`, `order_status_breakdown`, `average_order_value`, `repeat_customers`, `products_never_ordered`, `recent_orders`). Never accepts raw SQL from the model.
  - `compare_designs`: Compares `staging.flat_sales` against the 3NF tables to expose update, 1NF, 2NF, insert, and delete anomalies.

## 1NF, 2NF, and 3NF Normalization Walkthrough

### Starting Point: `staging.flat_sales` (`001_staging_flat_sales.sql`)

A flat spreadsheet of 28 sales rows across 12 months (`2026-01` to `2026-12`), repeating `customer_name`, `customer_email`, `customer_city`, `product_name`, `category_name`, and `category_description` on every line.

- **Update anomaly:** `Karachi Foods` appears with `customer_city = 'Karachi'` on earlier rows and `'Lahore'` on later rows after moving.
- **Insert anomaly:** A new product (`Green Tea 1kg`) cannot exist in the table without inventing a fake sale.
- **Delete anomaly:** Deleting `ORD-1025` (`Peshawar Depot`) erases that customer completely.

### First Normal Form (1NF) — `002_1nf_atomic_lines.sql`

- **Rule:** Every cell holds a single atomic value; no repeating groups or comma-separated lists.
- **Columns that broke 1NF:** `product_name`, `category_name`, and `quantity` on `ORD-1003`, `ORD-1012`, and `ORD-1021` (for example `"Basmati Rice 25kg, Cooking Oil 5L"` and `"2, 2"`).
- **Fix:** Created `staging.sales_1nf` keyed by `(order_ref, line_no)` and split each multi-product row into separate typed rows.

### Second Normal Form (2NF) — `003_2nf_entities.sql`

- **Rule:** In a table with a composite primary key `(order_ref, line_no)`, every non-key column must depend on the **whole** key, not just part of it.
- **Columns that broke 2NF:**
  - `customer_name`, `customer_email`, `customer_city`, and `order_date` depended only on `order_ref`.
  - `product_name`, `category_name`, and `category_description` depended only on the product.
- **Fix:** Split entities into `customers`, `orders`, `products`, and `order_items`, each scoped by `org_id` in every primary key and composite foreign key.
- **Copy Kept on Purpose (`order_items.unit_price`):** `unit_price` stays on each order line (deliberately breaking 3NF) because historical invoice totals must not change when a product's `catalog_price` later rises (for example, Basmati Rice increased from `$42.00` to `$45.00` in July 2026).

### Third Normal Form (3NF) & Constraints — `004_3nf_categories_and_constraints.sql`

- **Rule:** No non-key column may depend on another non-key column (no transitive dependencies).
- **Columns that broke 3NF:** On `products`, `category_description` depended on `category_name`, not directly on `(org_id, product_id)`.
- **Fix:** Extracted `categories` keyed by `(org_id, category_id)`, linked `products` via composite foreign key `(org_id, category_id) REFERENCES categories(org_id, category_id)`, dropped `category_name` and `category_description` from `products`, and enforced `NOT NULL`, `CHECK` (`quantity > 0`, `unit_price >= 0`, `catalog_price >= 0`, `status IN (...)`), and `UNIQUE` constraints.

## Entity-Relationship Diagram (3NF)

```mermaid
erDiagram
    CATEGORIES {
        text org_id PK
        text category_id PK
        text name
        text description
    }
    PRODUCTS {
        text org_id PK,FK
        text product_id PK
        text category_id FK
        text sku
        text name
        numeric catalog_price
    }
    CUSTOMERS {
        text org_id PK
        text customer_id PK
        text name
        text email
        text city
        timestamptz created_at
    }
    ORDERS {
        text org_id PK,FK
        text order_id PK
        text customer_id FK
        date order_date
        text status
    }
    ORDER_ITEMS {
        text org_id PK,FK
        text order_id PK,FK
        int line_no PK
        text product_id FK
        int quantity
        numeric unit_price
    }

    CATEGORIES ||--o{ PRODUCTS : "has"
    CUSTOMERS ||--o{ ORDERS : "places"
    ORDERS ||--|{ ORDER_ITEMS : "contains"
    PRODUCTS ||--o{ ORDER_ITEMS : "sold_in"
```

## How to Run, Migrate, Seed, Test, and Deploy

```bash
cd step-05-relational-databases
npm install
npm run db:migrate
npm run db:seed -- --org <your-org-id>
npm run typecheck
npm run check
npm test
```

Production secrets and deploy:

```bash
npx cf workers secrets update BETTER_AUTH_SECRET
npx cf workers secrets update DATABASE_URL
npm run deploy
```

## Client Testing & Screenshots

- **Claude (`claude.png`, `claude-2.png`):** Verified live OAuth sign-in for company `org_309b19a07abc4120`, `describe_schema` (4 categories, 6 customers, 8 products, 25 orders, 31 order_items), `answer_business_question` (`Green Tea 1kg` never ordered, Feb 2026 revenue `$269.00`), and `compare_designs` (Karachi Foods flat-table update anomaly vs single 3NF `customers` row).
- **ChatGPT (`chatgpt.png`, `chat-gpt.png`–`chat-gpt-6.png`):** Verified live custom connector sign-in and identical Stockroom sales results for `org_309b19a07abc4120`.

## Deployment & Verification Summary

- **Worker:** `learn-mcp-step-05` (`compatibilityDate: "2026-12-14"` UTC), deployed at `https://learn-mcp-step-05.yasir-elitetrading.workers.dev/mcp`.
- **Cloudflare D1:** `learn-mcp-step-05-auth` (`f7cf22d3-2fdf-4e44-976c-cf61a0822714`) migrated locally and remotely (`0001_better_auth_init.sql`).
- **Neon Project (`jolly-queen-63283937`):** SQL migrations `001`–`004` applied cleanly on `test`, `dev`, and `step-05` branches; company `org_309b19a07abc4120` seeded on `step-05` (`4` categories, `6` customers, `8` products, `25` orders, `31` order items).
- **Worker Secrets (`cf workers secrets list`):** `BETTER_AUTH_SECRET` and `DATABASE_URL` (`step-05` Neon branch) configured as `secret_text`.
- **Checks & Tests:** `npm run typecheck`, `npm run check` (`vp check`), and `npm test` (`vp test run`: 3 passed) all pass cleanly against the real Neon `test` branch inside `workerd`.

## Reflection

Learned: Why flat spreadsheet tables cause update, insert, and delete anomalies (such as Karachi Foods appearing in both Karachi and Lahore, or un-ordered products like `Green Tea 1kg` being impossible to store cleanly), and how normalizing across 1NF, 2NF, and 3NF with composite `(org_id, ...)` keys, foreign keys, and `CHECK` constraints keeps Stockroom sales data accurate in Neon Postgres.
Hard: Getting `pg` + `pg-cloudflare` running inside `@cloudflare/vitest-plugin` on `workerd` (fixing module resolution and cold-import timeouts), discovering the `cf v1.1.0` `workers secrets update` syntax, and ensuring `$env:DATABASE_URL` pointed to the `step-05` Neon branch during `db:seed`.
Next on my own: Using Hyperdrive connection pooling, pagination, transactions, and PostgreSQL row-level security (RLS) in Step 06 so multi-tenant database isolation is enforced by Postgres itself.
