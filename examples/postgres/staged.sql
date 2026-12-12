ALTER TABLE orders ADD COLUMN invoice_ref text;
ALTER TABLE orders ADD CONSTRAINT positive_total CHECK (total_cents >= 0) NOT VALID;
CREATE INDEX CONCURRENTLY orders_by_customer ON orders (customer_id);
