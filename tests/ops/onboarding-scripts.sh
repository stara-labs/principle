# Preserve the psql relative includes in the test's disposable database container.
copy_onboarding_scripts() {
  local container=$1 file
  docker exec "$container" mkdir /tmp/staging-app /tmp/staging-admin
  for file in verify-onboarding-owner prepare-onboarding retire-onboarding-grants; do
    docker cp "infra/staging-app/$file.sql" "$container:/tmp/staging-app/"
  done
  docker cp infra/staging-admin/bootstrap.sql "$container:/tmp/staging-admin/"
}
