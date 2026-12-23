-- Run inside the disposable PostgreSQL 17 fixture. No application rows,
-- defaults, comments, grants or constraint expressions leave the database.
SET search_path = pg_catalog;
WITH tables AS (
  SELECT c.oid, n.nspname || '.' || c.relname AS name
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE c.relkind IN ('r', 'p') AND n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
), columns AS (
  SELECT a.attrelid AS tab, a.attnum AS pos, a.attname AS name,
         format_type(a.atttypid, a.atttypmod) AS type, a.attnotnull AS required
  FROM pg_attribute a JOIN tables t ON t.oid = a.attrelid
  WHERE a.attnum > 0 AND NOT a.attisdropped
), keys AS (
  SELECT k.conrelid AS tab, k.contype AS kind, k.confrelid::regclass::text AS parent,
         ARRAY(SELECT c.name FROM unnest(k.conkey) WITH ORDINALITY AS part(num, ord)
               JOIN columns c ON c.tab = k.conrelid AND c.pos = part.num ORDER BY part.ord) AS fields,
         pg_get_constraintdef(k.oid) AS definition
  FROM pg_constraint k JOIN tables t ON t.oid = k.conrelid
), indexes AS (
  SELECT i.indrelid AS tab, pg_get_indexdef(i.indexrelid) AS definition,
         i.indpred IS NULL AND i.indexprs IS NULL AS unconditional,
         CASE WHEN i.indexprs IS NULL THEN pg_get_expr(i.indpred,i.indrelid) END AS predicate,
         ARRAY(SELECT c.name FROM unnest(i.indkey) WITH ORDINALITY AS part(num, ord)
               JOIN columns c ON c.tab = i.indrelid AND c.pos = part.num
               WHERE part.ord <= i.indnkeyatts ORDER BY part.ord) AS fields
  FROM pg_index i JOIN tables t ON t.oid = i.indrelid
  WHERE i.indisunique AND i.indisvalid AND NOT i.indisprimary
)
SELECT json_build_object(
  'version', (SELECT count(*) FROM public._prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL),
  -- Detect changes that a crow's foot cannot express, e.g. a different
  -- referenced key, delete action, check or partial unique predicate.
  'rules', (SELECT encode(sha256(convert_to(json_agg(ROW(t.name, d.definition)
              ORDER BY t.name COLLATE "C", d.definition COLLATE "C")::text, 'UTF8')), 'hex')
            FROM (SELECT tab, definition FROM keys UNION ALL SELECT tab, definition FROM indexes) d
            JOIN tables t ON t.oid = d.tab),
  'tables', json_agg(json_build_object(
    'name', t.name,
    'columns', ARRAY(SELECT json_build_object('name', name, 'type', type, 'required', required)
                     FROM columns WHERE tab = t.oid ORDER BY pos),
    'primary', COALESCE((SELECT fields FROM keys WHERE tab = t.oid AND kind = 'p'), '{}'),
    'unique', ARRAY(SELECT to_json(fields) FROM indexes WHERE tab = t.oid AND unconditional
                    ORDER BY definition COLLATE "C"),
    -- Each field is non-null on a matching reference. A partial unique
    -- subset guarded by that exact condition limits this relationship only.
    'foreign', ARRAY(SELECT json_build_object('parent', k.parent, 'fields', k.fields,
                      'uniqueOnMatch', EXISTS (
                        SELECT FROM indexes i CROSS JOIN LATERAL unnest(k.fields) AS f(name)
                        WHERE i.tab=k.tab AND i.fields <@ k.fields
                          AND i.predicate=format('(%I IS NOT NULL)', f.name)))
                     FROM keys k WHERE k.tab = t.oid AND k.kind = 'f' ORDER BY k.definition COLLATE "C")
  ) ORDER BY t.name COLLATE "C")
) FROM tables t;
