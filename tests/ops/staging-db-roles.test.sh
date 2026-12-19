#!/usr/bin/env bash
set -euo pipefail
trap 'printf "Failed %s at line %s\n" "${0##*/}" "$LINENO" >&2' ERR
cd "$(dirname "$0")/../.."
cid=$(docker run --rm -d --network none -e POSTGRES_HOST_AUTH_METHOD=trust -e POSTGRES_DB=principle_staging postgres:17)
cleanup() { docker rm -f "$cid" >/dev/null; }
trap cleanup EXIT
psql_in() { docker exec -i "$cid" psql -X -v ON_ERROR_STOP=1 -U postgres -d "${1:-principle_staging}"; }
for ((i=0; i<45; i++)); do
  if docker exec "$cid" pg_isready -q -U postgres -d principle_staging &&
     docker exec "$cid" pgrep -x -o postgres | grep -qx 1; then break; fi
  sleep 1
done
if psql_in postgres < infra/staging-app/bootstrap-roles.sql >/dev/null 2>&1; then
  echo 'Bootstrap should refuse the wrong database' >&2
  exit 1
fi
psql_in >/dev/null <<'SQL'
CREATE ROLE bootstrap_owner LOGIN CREATEROLE CREATEDB NOSUPERUSER;
ALTER DATABASE principle_staging OWNER TO bootstrap_owner;
SQL
bootstrap_as_owner() {
  docker exec -i "$cid" psql -X -v ON_ERROR_STOP=1 -U bootstrap_owner -d principle_staging
}
bootstrap_as_owner < infra/staging-app/bootstrap-roles.sql >/dev/null
if bootstrap_as_owner < infra/staging-app/bootstrap-roles.sql >/dev/null 2>&1; then
  echo 'Bootstrap should refuse rerunning against existing identities' >&2
  exit 1
fi
{
  echo 'SET ROLE principle_staging_migrator;'
  cat deploy/database/migrations/001-synthetic-records.sql
  cat <<'SQL'
CREATE TABLE public.schema_migrations (version integer PRIMARY KEY);
INSERT INTO public.schema_migrations VALUES (1);
INSERT INTO public.synthetic_records VALUES ('sample-return','Sample return');
SQL
} | psql_in >/dev/null
psql_in >/dev/null <<'SQL'
CREATE ROLE principle_staging_unapproved NOLOGIN;
DO $$
BEGIN
  IF has_database_privilege('principle_staging_unapproved',current_database(),'CONNECT') OR
     has_schema_privilege('principle_staging_unapproved','public','USAGE') OR
     has_database_privilege('principle_staging_runtime',current_database(),'TEMP') THEN
    RAISE EXCEPTION 'Unexpected default privilege';
  END IF;
  IF pg_has_role('bootstrap_owner','principle_staging_migrator','SET') OR
     pg_has_role('bootstrap_owner','principle_staging_migrator','USAGE') THEN
    RAISE EXCEPTION 'Bootstrap owner retained temporary migration privileges';
  END IF;
  IF EXISTS (
    SELECT FROM pg_roles WHERE rolname IN ('principle_staging_runtime','principle_staging_migrator')
      AND (rolcanlogin OR rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
  ) THEN RAISE EXCEPTION 'Unexpected bootstrap role attributes'; END IF;
END
$$;
SQL
result=$(psql_in <<'SQL'
\t on
\a
SET ROLE principle_staging_runtime;
SELECT version || ':' || label FROM public.schema_migrations, public.synthetic_records;
SQL
)
grep -qx '1:Sample return' <<<"$result"
for operation in 'INSERT INTO public.synthetic_records VALUES ('"'"'other'"'"','"'"'Other'"'"')' \
                 'UPDATE public.synthetic_records SET label = NULL' \
                 'DELETE FROM public.synthetic_records' \
                 'TRUNCATE public.synthetic_records' \
                 'CREATE TABLE public.forbidden (n integer)' \
                 'CREATE TEMP TABLE forbidden (n integer)'; do
  if output=$(printf '\\set VERBOSITY verbose\nSET ROLE principle_staging_runtime;\n%s;\n' "$operation" | psql_in 2>&1) ||
     ! grep -q 'ERROR:  42501:' <<<"$output"; then
    printf 'Expected permission denial for: %s\n' "$operation" >&2
    exit 1
  fi
done
echo 'Verified migration writes, runtime reads, runtime write denials, and bootstrap scope.'
