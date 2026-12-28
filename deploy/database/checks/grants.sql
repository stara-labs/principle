-- ACLs must be safe before and after Prisma runs. Read only pg_catalog so
-- the transaction holding the release lock never locks application tables.
WITH relations AS (
  SELECT c.oid, c.relowner, c.relacl, n.nspname || '.' || c.relname AS relation
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE c.relkind = 'r' AND n.nspname IN ('firm_access', 'protected_audit')
), definitions(kind, definition) AS (
  -- Pin the exact owner-to-owner table and column contract. The reader
  -- and writer can otherwise lose required grants or gain unrelated access.
  SELECT 'table grants', concat_ws('|', relation, g.grantee::regrole, g.privilege_type, g.is_grantable)
  FROM relations r, LATERAL aclexplode(r.relacl) g
  WHERE g.grantee <> r.relowner
  UNION ALL
  SELECT 'column grants', concat_ws('|', relation, a.attname, g.grantee::regrole, g.privilege_type, g.is_grantable)
  FROM relations r JOIN pg_attribute a ON a.attrelid = r.oid, LATERAL aclexplode(a.attacl) g
  WHERE g.grantee <> r.relowner
), fingerprints AS (
  SELECT kind, encode(sha256(convert_to(
    string_agg(definition, E'\n' ORDER BY definition COLLATE "C"), 'UTF8')), 'hex') AS digest
  FROM definitions GROUP BY kind
)
SELECT json_object_agg(kind, digest ORDER BY kind COLLATE "C") AS catalog FROM fingerprints;
