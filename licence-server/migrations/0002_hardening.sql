-- Invoices print what was true when the order was placed, even if the
-- seller details or GST rate change later.
ALTER TABLE orders ADD COLUMN seller_json TEXT NOT NULL DEFAULT '';
ALTER TABLE orders ADD COLUMN gst_rate REAL;
