BEGIN;
ALTER TABLE orders DROP COLUMN legacy_ref;
CREATE INDEX CONCURRENTLY orders_by_customer ON orders (customer_id);
COMMIT;
