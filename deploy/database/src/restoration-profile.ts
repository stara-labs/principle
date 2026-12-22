import type { PoolClient } from 'pg';

// No login needs table access. Inspect the same objects through pg_catalog
// before an upgrade and when an earlier profile encounters an installed 012.
const scope = `WITH firm AS (
    SELECT c.oid, c.relowner, c.relacl FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='firm_access' AND c.relname='organizations'
  ), barriers AS (
    SELECT a.* FROM pg_attribute a JOIN firm f ON f.oid=a.attrelid
    WHERE a.attname IN ('authentication_after','restoring_transaction') AND NOT a.attisdropped
  ), routines AS (
    SELECT p.*, n.nspowner FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='firm_access' AND p.proname IN
      ('await_restoration_commit','seal_restoration','activate','accept_staff','rotate_session')
  )`;

async function restorationProfileMatches(client: PoolClient, version: number) {
  if (version < 12) {
    const { rows: [state] } = await client.query(`${scope}
      SELECT NOT EXISTS (SELECT FROM barriers) AND NOT EXISTS (
        SELECT FROM routines WHERE proname IN ('await_restoration_commit','seal_restoration')
          OR (proname='activate' AND pronargs<>9)
      ) AS clean`);
    return state.clean === true;
  }
  const { rows: [state] } = await client.query(`${scope}
    SELECT (${barrierValid}) AND (${routinesValid}) AS valid`);
  return state.valid === true;
}

const barrierValid = `
  SELECT count(*)=1 AND bool_and(
    (SELECT count(*)=2 FROM barriers WHERE NOT atthasdef AND NOT attnotnull
      AND (attname,atttypid) IN (('authentication_after','timestamptz'::regtype),('restoring_transaction','xid8'::regtype)))
    AND NOT EXISTS (
      SELECT FROM aclexplode(coalesce(f.relacl,acldefault('r',f.relowner)))
      WHERE grantee<>f.relowner AND privilege_type='UPDATE')
    AND NOT EXISTS (
      SELECT FROM pg_attribute a, LATERAL aclexplode(a.attacl)
      WHERE a.attrelid=f.oid AND a.attname IN ('active','authentication_after','restoring_transaction')
        AND grantee<>f.relowner AND privilege_type='UPDATE')
    AND EXISTS (
      SELECT FROM pg_constraint WHERE conrelid=f.oid AND conname='restoration_barrier' AND convalidated
        AND pg_get_constraintdef(oid) = $$CHECK ((((restoring_transaction IS NULL) AND ((authentication_after IS NULL) OR isfinite(authentication_after))) OR ((restoring_transaction IS NOT NULL) AND (NOT (authentication_after IS DISTINCT FROM 'infinity'::timestamp with time zone)))))$$)
    AND EXISTS (
      SELECT FROM pg_trigger WHERE tgrelid=f.oid AND tgenabled='O' AND pg_get_triggerdef(oid)=
        'CREATE TRIGGER await_restoration_commit BEFORE UPDATE OF active ON firm_access.organizations FOR EACH ROW WHEN (((NOT old.active) AND new.active)) EXECUTE FUNCTION firm_access.await_restoration_commit()')
  ) FROM firm f`;

// Pin the PostgreSQL 17 prosrc bytes as well as the ledger. Replacing the
// body of an 009 function can otherwise leave the same signature and ACL.
const routinesValid = `
  WITH expected(name,args,body,definer) AS (VALUES
    ('activate','uuid, uuid, uuid, text, text, text, text, bigint, bytea',
      '0e3b96612ebc9e275af3c2a4bb23a0705f8a61708ff4386b9fed819b3f16bef9',true),
    ('activate','uuid, uuid, uuid, text, text, text, text, bigint, bigint, bytea',
      'd2c921c553a32d7119eee16fb2dadeaeef4bc9bfd501d96af0b61ce3e88da04f',true),
    ('accept_staff','uuid, uuid, text, text, text, text, bigint, bigint, bytea, text, text[]',
      'c5b57c1d3bfdf4fb37eac53bf06baa639c62f73b9c70539c9080e0b61c436b93',true),
    ('rotate_session','text, text, text, text, bigint, bigint, bytea, text[]',
      '70956a5b0b6e127e37aae2696c4f0a0830e4ef98ca99bcfe16c2c394fc178882',true),
    ('await_restoration_commit','',
      'b9ea1c1a8c0861ec7e0dffb01bbd2fa7d581b41d13fd46b54cbfb16bf952ddcc',false),
    ('seal_restoration','uuid, xid8',
      '43522c1dbb815712f21597dbfef0427e90604df557611caa3f9004410ad484b5',false)
  )
  SELECT count(*)=6 AND (SELECT count(*)=6 FROM routines)
    AND bool_and(p.proowner=p.nspowner AND p.prosecdef=e.definer AND p.pronargdefaults=0
      AND p.proisstrict=(p.proname<>'await_restoration_commit')
      AND p.provolatile='v' AND p.proconfig IS NOT DISTINCT FROM ARRAY['search_path=pg_catalog, pg_temp']
      AND encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')=e.body
      AND NOT has_function_privilege(0::oid,p.oid,'EXECUTE')
      AND NOT EXISTS (
        SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
        WHERE a.grantee<>p.proowner AND (a.is_grantable OR NOT (
          p.proname='accept_staff' OR (p.proname='activate' AND EXISTS (
            SELECT FROM routines legacy WHERE legacy.proname='activate' AND legacy.pronargs=9
              AND has_function_privilege(a.grantee,legacy.oid,'EXECUTE')
          ))
        ))
      ))
  FROM routines p JOIN expected e ON p.proname=e.name AND oidvectortypes(p.proargtypes)=e.args`;

export { restorationProfileMatches };
