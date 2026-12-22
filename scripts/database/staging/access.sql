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
    ('migration_history', ARRAY['id:integer:a','name:text:','run_on:timestamp without time zone:'],
      ARRAY['PRIMARY KEY (id)']),
    ('schema_migrations', ARRAY['version:integer:'],
      ARRAY['CHECK ((version = 1))','PRIMARY KEY (version)']),
    ('synthetic_records', ARRAY['key:text:','label:text:'], ARRAY['PRIMARY KEY (key)'])
  ) AS names(relation, fields, constraints)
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
    AND NOT (relrowsecurity OR relhasrules OR relispartition)
    AND NOT EXISTS (SELECT FROM pg_inherits WHERE o.oid IN (inhrelid, inhparent))
    AND NOT EXISTS (SELECT FROM pg_trigger WHERE tgrelid = o.oid))
    FROM objects o)
    AND EXISTS (SELECT FROM objects WHERE relkind = 'S' AND relname = 'migration_history_id_seq')
    AND (SELECT count(*) = 3 FROM expected e JOIN tables t ON t.relname = e.relation
      -- Keep this 002 shape aligned with migration-runner.ts inspect().
      WHERE t.relnatts = cardinality(e.fields)
        AND (SELECT count(*) FROM pg_index WHERE indrelid = t.oid) = 1
        AND EXISTS (SELECT FROM pg_index WHERE indrelid = t.oid AND indisprimary AND indisvalid)
        AND e.constraints = ARRAY(SELECT pg_get_constraintdef(oid) FROM pg_constraint
          WHERE conrelid = t.oid ORDER BY contype)
        AND NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid = t.oid AND NOT convalidated)
        AND e.fields = ARRAY(SELECT a.attname || ':' || format_type(a.atttypid, a.atttypmod)
            || ':' || a.attidentity::text
          FROM columns a WHERE a.attrelid = t.oid AND a.attnotnull AND NOT a.attisdropped
            AND a.attgenerated = '' AND NOT a.atthasdef AND a.attacl IS NULL
            AND a.attcollation IN (0, 'pg_catalog.default'::regcollation)
          ORDER BY a.attnum)) AS structure,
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
