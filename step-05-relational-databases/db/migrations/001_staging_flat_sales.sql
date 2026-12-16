-- Migration 001: Load the raw messy sales spreadsheet into staging.flat_sales
-- Demonstrates why unnormalized spreadsheets cause 1NF, 2NF, 3NF, update, insert, and delete anomalies.

CREATE SCHEMA IF NOT EXISTS staging;

DROP TABLE IF EXISTS staging.flat_sales;

CREATE TABLE staging.flat_sales (
	row_id INTEGER PRIMARY KEY,
	order_ref TEXT NOT NULL,
	order_date DATE NOT NULL,
	customer_name TEXT NOT NULL,
	customer_email TEXT NOT NULL,
	customer_city TEXT NOT NULL,
	product_name TEXT NOT NULL,
	category_name TEXT NOT NULL,
	category_description TEXT NOT NULL,
	unit_price NUMERIC(10, 2) NOT NULL,
	quantity TEXT NOT NULL
);

-- One full year of realistic Stockroom distributor sales (Jan–Dec 2026).
-- Intentional anomalies included for comparison:
-- 1) 1NF violation (multi-product cells): row_id 4, 14, 24 put two products in one cell.
-- 2) Update anomaly: Karachi Foods moved mid-year; earlier rows say 'Karachi', later rows say 'Lahore'.
-- 3) Insert anomaly: Cannot record a new catalog product (e.g. 'Green Tea 1kg') without a fake sale.
-- 4) Delete anomaly: Deleting row_id 28 ('Peshawar Depot') erases that customer completely.
INSERT INTO staging.flat_sales (
	row_id, order_ref, order_date, customer_name, customer_email, customer_city,
	product_name, category_name, category_description, unit_price, quantity
) VALUES
	(1,  'ORD-1001', '2026-01-08', 'Karachi Foods',     'orders@karachifoods.pk',     'Karachi',    'Basmati Rice 25kg',   'Grains & Staples',    'Bulk rice, flour, and dry pantry staples', 42.00, '5'),
	(2,  'ORD-1001', '2026-01-08', 'Karachi Foods',     'orders@karachifoods.pk',     'Karachi',    'Cooking Oil 5L',      'Cooking Oils',        'Refined sunflower and canola cooking oils', 16.50, '10'),
	(3,  'ORD-1002', '2026-01-21', 'Lahore Mart',       'buying@lahoremart.pk',        'Lahore',     'Whole Wheat Flour 20kg', 'Grains & Staples', 'Bulk rice, flour, and dry pantry staples', 18.00, '12'),
	(4,  'ORD-1003', '2026-02-05', 'Islamabad Grocers', 'stock@isbgrocers.pk',         'Islamabad',  'Basmati Rice 25kg, Cooking Oil 5L', 'Grains & Staples, Cooking Oils', 'Mixed bulk pantry and oils', 58.50, '2, 2'),
	(5,  'ORD-1004', '2026-02-17', 'Multan Traders',    'ap@multantraders.pk',         'Multan',     'UHT Milk Carton 12L', 'Dairy & Beverages',   'Long-life dairy, tea, and beverage packs', 19.00, '8'),
	(6,  'ORD-1005', '2026-03-04', 'Karachi Foods',     'orders@karachifoods.pk',     'Karachi',    'Kraft Boxes 50pk',    'Packaging Supplies',  'Shipping cartons, wraps, and food containers', 24.00, '4'),
	(7,  'ORD-1006', '2026-03-19', 'Faisalabad Supply', 'supply@fsdsupply.pk',         'Faisalabad', 'Cooking Oil 5L',      'Cooking Oils',        'Refined sunflower and canola cooking oils', 16.50, '15'),
	(8,  'ORD-1006', '2026-03-19', 'Faisalabad Supply', 'supply@fsdsupply.pk',         'Faisalabad', 'Black Tea 5kg',       'Dairy & Beverages',   'Long-life dairy, tea, and beverage packs', 28.00, '3'),
	(9,  'ORD-1007', '2026-04-06', 'Lahore Mart',       'buying@lahoremart.pk',        'Lahore',     'Basmati Rice 25kg',   'Grains & Staples',    'Bulk rice, flour, and dry pantry staples', 42.00, '8'),
	(10, 'ORD-1008', '2026-04-22', 'Islamabad Grocers', 'stock@isbgrocers.pk',         'Islamabad',  'UHT Milk Carton 12L', 'Dairy & Beverages',   'Long-life dairy, tea, and beverage packs', 19.00, '14'),
	(11, 'ORD-1009', '2026-05-09', 'Multan Traders',    'ap@multantraders.pk',         'Multan',     'Whole Wheat Flour 20kg', 'Grains & Staples', 'Bulk rice, flour, and dry pantry staples', 18.00, '10'),
	(12, 'ORD-1010', '2026-05-24', 'Karachi Foods',     'orders@karachifoods.pk',     'Karachi',    'Canola Oil 5L',       'Cooking Oils',        'Refined sunflower and canola cooking oils', 17.50, '6'),
	(13, 'ORD-1011', '2026-06-11', 'Faisalabad Supply', 'supply@fsdsupply.pk',         'Faisalabad', 'Basmati Rice 25kg',   'Grains & Staples',    'Bulk rice, flour, and dry pantry staples', 42.00, '6'),
	(14, 'ORD-1012', '2026-06-27', 'Lahore Mart',       'buying@lahoremart.pk',        'Lahore',     'Black Tea 5kg, Kraft Boxes 50pk', 'Dairy & Beverages, Packaging Supplies', 'Tea and shipping cartons', 52.00, '4, 2'),
	(15, 'ORD-1013', '2026-07-08', 'Islamabad Grocers', 'stock@isbgrocers.pk',         'Islamabad',  'Cooking Oil 5L',      'Cooking Oils',        'Refined sunflower and canola cooking oils', 16.50, '12'),
	(16, 'ORD-1014', '2026-07-19', 'Karachi Foods',     'orders@karachifoods.pk',     'Lahore',     'Basmati Rice 25kg',   'Grains & Staples',    'Bulk rice, flour, and dry pantry staples', 45.00, '7'),
	(17, 'ORD-1015', '2026-08-03', 'Multan Traders',    'ap@multantraders.pk',         'Multan',     'Canola Oil 5L',       'Cooking Oils',        'Refined sunflower and canola cooking oils', 17.50, '9'),
	(18, 'ORD-1016', '2026-08-18', 'Faisalabad Supply', 'supply@fsdsupply.pk',         'Faisalabad', 'UHT Milk Carton 12L', 'Dairy & Beverages',   'Long-life dairy, tea, and beverage packs', 19.00, '11'),
	(19, 'ORD-1017', '2026-09-05', 'Lahore Mart',       'buying@lahoremart.pk',        'Lahore',     'Canola Oil 5L',       'Cooking Oils',        'Refined sunflower and canola cooking oils', 17.50, '8'),
	(20, 'ORD-1017', '2026-09-05', 'Lahore Mart',       'buying@lahoremart.pk',        'Lahore',     'Whole Wheat Flour 20kg', 'Grains & Staples', 'Bulk rice, flour, and dry pantry staples', 18.00, '6'),
	(21, 'ORD-1018', '2026-09-21', 'Karachi Foods',     'orders@karachifoods.pk',     'Lahore',     'Black Tea 5kg',       'Dairy & Beverages',   'Long-life dairy, tea, and beverage packs', 28.00, '5'),
	(22, 'ORD-1019', '2026-10-07', 'Islamabad Grocers', 'stock@isbgrocers.pk',         'Islamabad',  'Basmati Rice 25kg',   'Grains & Staples',    'Bulk rice, flour, and dry pantry staples', 45.00, '10'),
	(23, 'ORD-1020', '2026-10-20', 'Multan Traders',    'ap@multantraders.pk',         'Multan',     'Cooking Oil 5L',      'Cooking Oils',        'Refined sunflower and canola cooking oils', 16.50, '14'),
	(24, 'ORD-1021', '2026-11-04', 'Faisalabad Supply', 'supply@fsdsupply.pk',         'Faisalabad', 'Whole Wheat Flour 20kg, UHT Milk Carton 12L', 'Grains & Staples, Dairy & Beverages', 'Flour and dairy restock', 37.00, '5, 4'),
	(25, 'ORD-1022', '2026-11-18', 'Lahore Mart',       'buying@lahoremart.pk',        'Lahore',     'Basmati Rice 25kg',   'Grains & Staples',    'Bulk rice, flour, and dry pantry staples', 45.00, '9'),
	(26, 'ORD-1023', '2026-11-29', 'Karachi Foods',     'orders@karachifoods.pk',     'Lahore',     'UHT Milk Carton 12L', 'Dairy & Beverages',   'Long-life dairy, tea, and beverage packs', 19.00, '16'),
	(27, 'ORD-1024', '2026-12-03', 'Islamabad Grocers', 'stock@isbgrocers.pk',         'Islamabad',  'Black Tea 5kg',       'Dairy & Beverages',   'Long-life dairy, tea, and beverage packs', 28.00, '6'),
	(28, 'ORD-1025', '2026-12-09', 'Peshawar Depot',    'ops@peshawardepot.pk',        'Peshawar',   'Kraft Boxes 50pk',    'Packaging Supplies',  'Shipping cartons, wraps, and food containers', 24.00, '7');
