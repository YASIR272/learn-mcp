-- Migration 004: Third Normal Form (3NF) & Final Constraints
-- Rule: No non-key column depends on another non-key column (no transitive dependencies).
-- Violation in 2NF products: category_description depends on category_name, not directly on (org_id, product_id).
-- Fix: Extract categories keyed by (org_id, category_id), link products via composite FK (org_id, category_id),
--      drop category_name and category_description from products, and enforce NOT NULL, CHECK, and UNIQUE constraints.

CREATE TABLE categories (
	org_id TEXT NOT NULL,
	category_id TEXT NOT NULL,
	name TEXT NOT NULL,
	description TEXT NOT NULL,
	PRIMARY KEY (org_id, category_id),
	UNIQUE (org_id, name)
);

INSERT INTO categories (org_id, category_id, name, description)
SELECT DISTINCT
	p.org_id,
	'cat_' || TRIM(BOTH '_' FROM LOWER(REGEXP_REPLACE(p.category_name, '[^a-zA-Z0-9]+', '_', 'g'))) AS category_id,
	p.category_name AS name,
	p.category_description AS description
FROM products p;

ALTER TABLE products ADD COLUMN category_id TEXT;

UPDATE products p
SET category_id = c.category_id
FROM categories c
WHERE c.org_id = p.org_id
	AND c.name = p.category_name;

ALTER TABLE products ALTER COLUMN category_id SET NOT NULL;

ALTER TABLE products
	ADD CONSTRAINT fk_products_category
	FOREIGN KEY (org_id, category_id) REFERENCES categories (org_id, category_id) ON DELETE RESTRICT;

ALTER TABLE products
	DROP COLUMN category_name,
	DROP COLUMN category_description;

ALTER TABLE products
	ADD CONSTRAINT uq_products_org_name UNIQUE (org_id, name);

CREATE INDEX IF NOT EXISTS idx_orders_org_date ON orders (org_id, order_date DESC);
CREATE INDEX IF NOT EXISTS idx_orders_org_customer ON orders (org_id, customer_id);
CREATE INDEX IF NOT EXISTS idx_order_items_org_product ON order_items (org_id, product_id);
CREATE INDEX IF NOT EXISTS idx_products_org_category ON products (org_id, category_id);
