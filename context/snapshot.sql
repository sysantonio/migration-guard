-- Read-only catalog metadata for simple ordinary public tables.
-- Row counts are deliberately unknown; pg_class estimates are not exact.
SELECT jsonb_build_object(
  'version', 1,
  'defaultSchema', 'public',
  'tables', coalesce(jsonb_agg(
    jsonb_build_object(
      'schema', n.nspname,
      'name', c.relname,
      'rows', null,
      'columns', (
        SELECT coalesce(jsonb_agg(
          jsonb_build_object('name', a.attname, 'nullable', NOT a.attnotnull,
            'nulls', CASE WHEN a.attnotnull THEN 0 ELSE NULL END)
          ORDER BY a.attnum), '[]'::jsonb)
        FROM pg_attribute a
        WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped
      ),
      'indexes', (
        SELECT coalesce(jsonb_agg(
          jsonb_build_object('name', ci.relname, 'columns', (
            SELECT jsonb_agg(a.attname ORDER BY k.ord)
            FROM unnest(i.indkey) WITH ORDINALITY AS k(attnum,ord)
            JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum=k.attnum
          )) ORDER BY ci.relname), '[]'::jsonb)
        FROM pg_index i JOIN pg_class ci ON ci.oid=i.indexrelid
        JOIN pg_am am ON am.oid=ci.relam
        WHERE i.indrelid=c.oid AND i.indisvalid AND i.indisready
          AND i.indpred IS NULL AND i.indexprs IS NULL
          AND i.indnkeyatts=i.indnatts AND am.amname='btree'
          AND NOT EXISTS (SELECT 1 FROM unnest(i.indkey) k WHERE k<=0)
      )
    ) ORDER BY n.nspname,c.relname
  ),'[]'::jsonb)
)
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE n.nspname='public' AND c.relkind='r' AND NOT c.relispartition
  AND NOT EXISTS (SELECT 1 FROM pg_inherits h WHERE h.inhrelid=c.oid OR h.inhparent=c.oid);
