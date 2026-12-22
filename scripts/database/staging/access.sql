-- Reject extra objects or grants before querying through the two workload logins.
WITH objects AS (
  SELECT c.* FROM pg_class c
  WHERE c.relnamespace = 'public'::regnamespace AND c.relkind <> 'i'
), tables AS (
  SELECT * FROM objects WHERE relkind = 'r'
), columns AS (
  SELECT a.* FROM pg_attribute a JOIN tables t ON t.oid = a.attrelid WHERE a.attnum > 0
), expected AS (
  SELECT * FROM (VALUES
    ('migration_history', ARRAY['id:integer','name:text','run_on:timestamp without time zone']),
    ('schema_migrations', ARRAY['version:integer']),
    ('synthetic_records', ARRAY['key:text','label:text'])
  ) AS names(relation, fields)
), future_grants AS (
  SELECT d.defaclnamespace, a.* FROM pg_default_acl d, aclexplode(d.defaclacl) a
  WHERE d.defaclrole = $1::oid AND d.defaclobjtype = 'r'
    AND d.defaclnamespace IN (0, 'public'::regnamespace) AND a.grantee <> d.defaclrole
)
SELECT
  (SELECT count(*) = 1 AND bool_and(defaclnamespace = 'public'::regnamespace
    AND grantee = $2::oid AND privilege_type = 'SELECT' AND NOT is_grantable)
    FROM future_grants) AS defaults,
  (SELECT count(*) = 4 AND bool_and(relowner = $1::oid AND relpersistence = 'p'
    AND NOT (relrowsecurity OR relhasrules OR relispartition OR relhassubclass)
    AND NOT EXISTS (SELECT FROM pg_trigger WHERE tgrelid = o.oid))
    FROM objects o)
    AND EXISTS (SELECT FROM objects WHERE relkind = 'S' AND relname = 'migration_history_id_seq')
    AND (SELECT count(*) = 3 FROM expected e JOIN tables t ON t.relname = e.relation
      WHERE t.relnatts = cardinality(e.fields)
        AND e.fields = ARRAY(SELECT a.attname || ':' || format_type(a.atttypid, a.atttypmod)
          FROM columns a WHERE a.attrelid = t.oid AND a.attnotnull AND NOT a.attisdropped
            AND a.attgenerated = '' AND NOT a.atthasdef AND a.attacl IS NULL
            AND a.attidentity = CASE WHEN a.attname = 'id' THEN 'a' ELSE '' END
          ORDER BY a.attnum)
        AND EXISTS (SELECT FROM pg_index WHERE indrelid = t.oid AND indisprimary AND indisvalid
          AND indnkeyatts = 1 AND indkey[0] = 1))
    AND EXISTS (SELECT FROM pg_constraint WHERE conrelid = 'public.schema_migrations'::regclass
      AND convalidated AND pg_get_constraintdef(oid) = 'CHECK ((version = 1))') AS structure,
  NOT EXISTS (SELECT FROM objects o, aclexplode(o.relacl) a
    WHERE a.grantee <> o.relowner AND NOT (a.grantee = $2::oid AND a.privilege_type = 'SELECT'
      AND NOT a.is_grantable AND o.relname IN ('schema_migrations','synthetic_records')))
    AND (SELECT bool_and(has_table_privilege($1::oid, t.oid, 'SELECT')) FROM tables t)
    AND has_table_privilege($1::oid, 'public.migration_history', 'INSERT')
    AND has_table_privilege($1::oid, 'public.synthetic_records', 'INSERT')
    AND has_sequence_privilege($1::oid, 'public.migration_history_id_seq', 'USAGE')
    AND NOT has_any_column_privilege(current_user, 'public.migration_history', 'SELECT')
    AND NOT has_any_column_privilege($2::oid, 'public.migration_history', 'SELECT, INSERT, UPDATE, REFERENCES')
    AND NOT has_sequence_privilege($2::oid, 'public.migration_history_id_seq', 'USAGE, SELECT, UPDATE')
    AND (SELECT bool_and(has_table_privilege($2::oid, t.oid, 'SELECT'))
      FROM tables t WHERE t.relname IN ('schema_migrations','synthetic_records')) AS permissions;
