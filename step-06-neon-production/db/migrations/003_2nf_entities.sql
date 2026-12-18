-- Migration 003: Second Normal Form (2NF)
-- Rule: In a table with a composite key (order_ref, line_no), every non-key column must depend on the WHOLE key, not part of it.
-- Violations in staging.sales_1nf:
--   - customer_name, customer_email, customer_city, and order_date depend only on order_ref (partial dependency).
--   - product_name, category_name, and category_description depend only on the product (partial dependency).
-- Fix: Split into customers, orders, products, and order_items, scoped by org_id in every primary and foreign key.
-- Deliberate copy on purpose: order_items.unit_price stays on each line so past invoices never change when catalog prices rise (e.g. Basmati Rice rose from 42.00 to 45.00 in July 2026).

DROP TABLE IF EXISTS order_items CASCADE;
DROP TABLE IF EXISTS orders CASCADE;
DROP TABLE IF EXISTS products CASCADE;
DROP TABLE IF EXISTS categories CASCADE;
DROP TABLE IF EXISTS customers CASCADE;

CREATE TABLE customers (
	org_id TEXT NOT NULL,
	customer_id TEXT NOT NULL,
	name TEXT NOT NULL,
	email TEXT NOT NULL,
	city TEXT NOT NULL,
	created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
	PRIMARY KEY (org_id, customer_id),
	UNIQUE (org_id, email)
);

CREATE TABLE orders (
	org_id TEXT NOT NULL,
	order_id TEXT NOT NULL,
	customer_id TEXT NOT NULL,
	order_date DATE NOT NULL,
	status TEXT NOT NULL DEFAULT 'paid' CHECK (status IN ('paid', 'pending', 'cancelled')),
	PRIMARY KEY (org_id, order_id),
	FOREIGN KEY (org_id, customer_id) REFERENCES customers (org_id, customer_id) ON DELETE RESTRICT
);

-- Note: category_name & category_description still sit on products here so Migration 004 can isolate the 3NF step clearly.
CREATE TABLE products (
	org_id TEXT NOT NULL,
	product_id TEXT NOT NULL,
	sku TEXT NOT NULL,
	name TEXT NOT NULL,
	catalog_price NUMERIC(10, 2) NOT NULL CHECK (catalog_price >= 0),
	category_name TEXT NOT NULL,
	category_description TEXT NOT NULL,
	PRIMARY KEY (org_id, product_id),
	UNIQUE (org_id, sku)
);

CREATE TABLE order_items (
	org_id TEXT NOT NULL,
	order_id TEXT NOT NULL,
	line_no INTEGER NOT NULL CHECK (line_no > 0),
	product_id TEXT NOT NULL,
	quantity INTEGER NOT NULL CHECK (quantity > 0),
	unit_price NUMERIC(10, 2) NOT NULL CHECK (unit_price >= 0), -- Intentional copy on purpose: historical sale price
	PRIMARY KEY (org_id, order_id, line_no),
	FOREIGN KEY (org_id, order_id) REFERENCES orders (org_id, order_id) ON DELETE CASCADE,
	FOREIGN KEY (org_id, product_id) REFERENCES products (org_id, product_id) ON DELETE RESTRICT
);

-- Load cleaned entities for the demo company ('org_demo_stockroom').
-- Canonicalize Karachi Foods' latest city ('Lahore') in one customer row, resolving the update anomaly.
INSERT INTO customers (org_id, customer_id, name, email, city)
SELECT DISTINCT ON (customer_email)
	'org_demo_stockroom' AS org_id,
	'cust_' || LOWER(REGEXP_REPLACE(SPLIT_PART(customer_email, '@', 1), '[^a-z0-9]+', '_', 'g')) AS customer_id,
	customer_name,
	customer_email,
	customer_city
FROM staging.sales_1nf
ORDER BY customer_email, order_date DESC;

INSERT INTO products (org_id, product_id, sku, name, catalog_price, category_name, category_description)
SELECT DISTINCT ON (product_name)
	'org_demo_stockroom' AS org_id,
	'prod_' || LOWER(REGEXP_REPLACE(product_name, '[^a-zA-Z0-9]+', '_', 'g')) AS product_id,
	'SKU-' || UPPER(SUBSTRING(MD5(product_name) FROM 1 FOR 6)) AS sku,
	product_name,
	unit_price AS catalog_price,
	category_name,
	category_description
FROM staging.sales_1nf
ORDER BY product_name, order_date DESC;

-- Add a standalone catalog product with zero orders yet (solves the insert anomaly).
INSERT INTO products (org_id, product_id, sku, name, catalog_price, category_name, category_description)
VALUES (
	'org_demo_stockroom',
	'prod_green_tea_1kg',
	'SKU-GREENTEA',
	'Green Tea 1kg',
	31.00,
	'Dairy & Beverages',
	'Long-life dairy, tea, and beverage packs'
);

INSERT INTO orders (org_id, order_id, customer_id, order_date, status)
SELECT DISTINCT
	'org_demo_stockroom' AS org_id,
	s.order_ref AS order_id,
	c.customer_id,
	s.order_date,
	CASE
		WHEN s.order_ref = 'ORD-1025' THEN 'pending'
		WHEN s.order_ref = 'ORD-1010' THEN 'cancelled'
		ELSE 'paid'
	END AS status
FROM staging.sales_1nf s
INNER JOIN customers c
	ON c.org_id = 'org_demo_stockroom'
	AND c.email = s.customer_email;

INSERT INTO order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
SELECT
	'org_demo_stockroom' AS org_id,
	s.order_ref AS order_id,
	s.line_no,
	p.product_id,
	s.quantity,
	s.unit_price
FROM staging.sales_1nf s
INNER JOIN products p
	ON p.org_id = 'org_demo_stockroom'
	AND p.name = s.product_name;
