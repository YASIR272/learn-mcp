-- Migration 002: First Normal Form (1NF)
-- Rule: Every cell holds one atomic value, and there are no repeating groups (such as "Product A, Product B").
-- Violation in staging.flat_sales: row_id 4, 14, and 24 store comma-separated product names, categories, and quantities in one row.
-- Fix: Create staging.sales_1nf with primary key (order_ref, line_no), splitting multi-product cells into separate rows.

DROP TABLE IF EXISTS staging.sales_1nf;

CREATE TABLE staging.sales_1nf (
	order_ref TEXT NOT NULL,
	line_no INTEGER NOT NULL CHECK (line_no > 0),
	order_date DATE NOT NULL,
	customer_name TEXT NOT NULL,
	customer_email TEXT NOT NULL,
	customer_city TEXT NOT NULL,
	product_name TEXT NOT NULL,
	category_name TEXT NOT NULL,
	category_description TEXT NOT NULL,
	unit_price NUMERIC(10, 2) NOT NULL CHECK (unit_price >= 0),
	quantity INTEGER NOT NULL CHECK (quantity > 0),
	PRIMARY KEY (order_ref, line_no)
);

-- Copy all atomic single-product rows first, assigning sequential line numbers per order_ref.
INSERT INTO staging.sales_1nf (
	order_ref, line_no, order_date, customer_name, customer_email, customer_city,
	product_name, category_name, category_description, unit_price, quantity
)
SELECT
	order_ref,
	ROW_NUMBER() OVER (PARTITION BY order_ref ORDER BY row_id) AS line_no,
	order_date,
	customer_name,
	customer_email,
	customer_city,
	product_name,
	category_name,
	category_description,
	unit_price,
	quantity::INTEGER
FROM staging.flat_sales
WHERE product_name NOT LIKE '%,%';

-- Split the 3 multi-product rows (ORD-1003, ORD-1012, ORD-1021) into atomic rows with accurate unit prices.
INSERT INTO staging.sales_1nf (
	order_ref, line_no, order_date, customer_name, customer_email, customer_city,
	product_name, category_name, category_description, unit_price, quantity
) VALUES
	('ORD-1003', 1, '2026-02-05', 'Islamabad Grocers', 'stock@isbgrocers.pk', 'Islamabad', 'Basmati Rice 25kg',   'Grains & Staples',   'Bulk rice, flour, and dry pantry staples',     42.00, 2),
	('ORD-1003', 2, '2026-02-05', 'Islamabad Grocers', 'stock@isbgrocers.pk', 'Islamabad', 'Cooking Oil 5L',      'Cooking Oils',       'Refined sunflower and canola cooking oils',    16.50, 2),
	('ORD-1012', 1, '2026-06-27', 'Lahore Mart',       'buying@lahoremart.pk', 'Lahore',   'Black Tea 5kg',       'Dairy & Beverages',  'Long-life dairy, tea, and beverage packs',     28.00, 4),
	('ORD-1012', 2, '2026-06-27', 'Lahore Mart',       'buying@lahoremart.pk', 'Lahore',   'Kraft Boxes 50pk',    'Packaging Supplies', 'Shipping cartons, wraps, and food containers', 24.00, 2),
	('ORD-1021', 1, '2026-11-04', 'Faisalabad Supply', 'supply@fsdsupply.pk', 'Faisalabad','Whole Wheat Flour 20kg','Grains & Staples', 'Bulk rice, flour, and dry pantry staples',     18.00, 5),
	('ORD-1021', 2, '2026-11-04', 'Faisalabad Supply', 'supply@fsdsupply.pk', 'Faisalabad','UHT Milk Carton 12L', 'Dairy & Beverages',  'Long-life dairy, tea, and beverage packs',     19.00, 4);
