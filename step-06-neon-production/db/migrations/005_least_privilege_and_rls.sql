-- Migration 005: Least-privilege connector role, Forced Row-Level Security, and Lesson 19.10 gap closures.
-- Note: The connector role MUST be created via SQL with NOBYPASSRLS (never via the Neon console/API,
-- which adds new roles to neon_superuser with BYPASSRLS).

DO $$
BEGIN
	IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_connector') THEN
		CREATE ROLE stockroom_connector WITH
			LOGIN
			NOSUPERUSER
			NOCREATEDB
			NOCREATEROLE
			NOINHERIT
			NOREPLICATION
			NOBYPASSRLS;
	ELSE
		ALTER ROLE stockroom_connector WITH
			LOGIN
			NOSUPERUSER
			NOCREATEDB
			NOCREATEROLE
			NOINHERIT
			NOREPLICATION
			NOBYPASSRLS;
	END IF;
END $$;

-- Schema and table permissions: connector can read/write business rows, never alter schema or touch migrations.
REVOKE CREATE ON SCHEMA public FROM PUBLIC, stockroom_connector;
GRANT USAGE ON SCHEMA public TO stockroom_connector;

REVOKE ALL ON TABLE schema_migrations FROM PUBLIC, stockroom_connector;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
	categories,
	customers,
	products,
	orders,
	order_items
TO stockroom_connector;

-- Allow read-only access to the unnormalized staging comparison tables used by compare_designs/describe_schema.
GRANT USAGE ON SCHEMA staging TO stockroom_connector;
GRANT SELECT ON TABLE staging.flat_sales, staging.sales_1nf TO stockroom_connector;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE staging.flat_sales, staging.sales_1nf FROM stockroom_connector;

-- Lesson 19.10: Row-level security does NOT apply to TRUNCATE. Revoke TRUNCATE from both roles and PUBLIC.
REVOKE TRUNCATE ON TABLE
	categories,
	customers,
	products,
	orders,
	order_items
FROM PUBLIC, stockroom_connector;

DO $$
BEGIN
	EXECUTE format(
		'REVOKE TRUNCATE ON TABLE categories, customers, products, orders, order_items FROM %I',
		current_user
	);
END $$;

-- Lesson 19.10: Prevent connector from calling any functions in public unless explicitly granted.
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC, stockroom_connector;

-- Enable AND FORCE row-level security on every business table so even the table owner cannot bypass policies.
ALTER TABLE categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE categories FORCE ROW LEVEL SECURITY;

ALTER TABLE customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE customers FORCE ROW LEVEL SECURITY;

ALTER TABLE products ENABLE ROW LEVEL SECURITY;
ALTER TABLE products FORCE ROW LEVEL SECURITY;

ALTER TABLE orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE orders FORCE ROW LEVEL SECURITY;

ALTER TABLE order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE order_items FORCE ROW LEVEL SECURITY;

-- Policies apply to ALL roles (not only stockroom_connector) and fail closed when app.tenant_id is unset or empty.
DROP POLICY IF EXISTS tenant_isolation_categories ON categories;
CREATE POLICY tenant_isolation_categories ON categories
	FOR ALL
	USING (org_id = NULLIF(current_setting('app.tenant_id', true), ''))
	WITH CHECK (org_id = NULLIF(current_setting('app.tenant_id', true), ''));

DROP POLICY IF EXISTS tenant_isolation_customers ON customers;
CREATE POLICY tenant_isolation_customers ON customers
	FOR ALL
	USING (org_id = NULLIF(current_setting('app.tenant_id', true), ''))
	WITH CHECK (org_id = NULLIF(current_setting('app.tenant_id', true), ''));

DROP POLICY IF EXISTS tenant_isolation_products ON products;
CREATE POLICY tenant_isolation_products ON products
	FOR ALL
	USING (org_id = NULLIF(current_setting('app.tenant_id', true), ''))
	WITH CHECK (org_id = NULLIF(current_setting('app.tenant_id', true), ''));

DROP POLICY IF EXISTS tenant_isolation_orders ON orders;
CREATE POLICY tenant_isolation_orders ON orders
	FOR ALL
	USING (org_id = NULLIF(current_setting('app.tenant_id', true), ''))
	WITH CHECK (org_id = NULLIF(current_setting('app.tenant_id', true), ''));

DROP POLICY IF EXISTS tenant_isolation_order_items ON order_items;
CREATE POLICY tenant_isolation_order_items ON order_items
	FOR ALL
	USING (org_id = NULLIF(current_setting('app.tenant_id', true), ''))
	WITH CHECK (org_id = NULLIF(current_setting('app.tenant_id', true), ''));
