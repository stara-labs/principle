-- The Prisma schema cannot describe every PostgreSQL grant, check, trigger
-- or routine. Compare definitions from the installed catalog, never row data.
-- Stable names, byte ordering and a fixed search path keep OIDs and locale out.
WITH relations AS (
  SELECT c.oid, c.relowner, c.relacl, n.nspname, n.nspname || '.' || c.relname AS relation
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE c.relkind = 'r' AND (n.nspname IN ('firm_access', 'protected_audit')
    OR (n.nspname = 'public' AND c.relname IN ('database_readiness', 'synthetic_records')))
), definitions(kind, definition) AS (
  -- Pin the exact owner-to-owner table and column contract. The reader
  -- and writer can otherwise lose required grants or gain unrelated access.
  SELECT 'table grants', concat_ws('|', relation, g.grantee::regrole, g.privilege_type, g.is_grantable)
  FROM relations r, LATERAL aclexplode(r.relacl) g
  WHERE nspname <> 'public' AND g.grantee <> r.relowner
  UNION ALL
  SELECT 'column grants', concat_ws('|', relation, a.attname, g.grantee::regrole, g.privilege_type, g.is_grantable)
  FROM relations r JOIN pg_attribute a ON a.attrelid = r.oid, LATERAL aclexplode(a.attacl) g
  WHERE nspname <> 'public' AND g.grantee <> r.relowner
  UNION ALL
  SELECT 'columns', concat_ws('|', relation, a.attname, format_type(a.atttypid, a.atttypmod),
    a.attnotnull, a.attidentity, a.attcollation::regcollation, pg_get_expr(d.adbin, d.adrelid))
  FROM relations r JOIN pg_attribute a ON a.attrelid = r.oid
    LEFT JOIN pg_attrdef d ON d.adrelid = r.oid AND d.adnum = a.attnum
  WHERE a.attnum > 0 AND NOT a.attisdropped
  UNION ALL
  SELECT 'constraints', concat_ws('|', relation, k.conname, k.convalidated, pg_get_constraintdef(k.oid))
  FROM relations r JOIN pg_constraint k ON k.conrelid = r.oid
  UNION ALL
  SELECT 'indexes', concat_ws('|', i.indisvalid, i.indisready, pg_get_indexdef(i.indexrelid))
  FROM relations r JOIN pg_index i ON i.indrelid = r.oid
  UNION ALL
  SELECT 'triggers', concat_ws('|', t.tgenabled, pg_get_triggerdef(t.oid))
  FROM relations r JOIN pg_trigger t ON t.tgrelid = r.oid WHERE NOT t.tgisinternal
  UNION ALL
  SELECT 'routines', pg_get_functiondef(p.oid)
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname IN ('firm_access', 'protected_audit')
), fingerprints AS (
  SELECT kind, encode(sha256(convert_to(
    string_agg(definition, E'\n' ORDER BY definition COLLATE "C"), 'UTF8')), 'hex') AS digest
  FROM definitions GROUP BY kind
)
SELECT json_object_agg(kind, digest ORDER BY kind COLLATE "C") AS catalog FROM fingerprints;
