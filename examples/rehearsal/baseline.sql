CREATE TABLE orders (id integer PRIMARY KEY, customer_id integer, amount integer);
INSERT INTO orders SELECT n, n%5000, n%100 FROM generate_series(1,100000) n;
CREATE INDEX orders_customer_lookup ON orders(customer_id);
