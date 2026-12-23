mock_provider "google" {
  override_resource {
    target = google_service_account.runtime
    values = { email = "runtime@example.test" }
  }

  override_resource {
    target = google_service_account.migration
    values = { email = "migration@example.test" }
  }

  override_resource {
    target = google_service_account.smoke
    values = { email = "smoke@example.test" }
  }
}

variables {
  network_name = "principle-staging-test"
  subnet_name  = "principle-staging-test-central"
  app_release  = jsondecode(file("tests/observed-release.json"))
}

# Both logins connect to one instance. Each reads only its own credential.
run "only_runtime_and_migration_have_connectors" {
  command = plan
  assert {
    condition     = toset(keys(google_project_iam_member.app_cloudsql_client)) == toset(["prisma_runtime", "migration"])
    error_message = "Limit Cloud SQL client bindings to the runtime and migration identities."
  }
}

run "runtime_connector_is_scoped_to_prisma" {
  command = plan
  assert {
    condition = one([
      for key, grant in google_project_iam_member.app_cloudsql_client :
      { member = grant.member, role = grant.role, scope = one(grant.condition).expression } if key == "prisma_runtime"
      ]) == {
      member = "serviceAccount:runtime@example.test"
      role   = "roles/cloudsql.client"
      scope  = "resource.name == 'projects/principle-staging-202611/instances/principle-staging-prisma'"
    }
    error_message = "Grant the runtime connector access only on the staging Prisma instance."
  }
}

run "migration_connector_is_scoped_to_prisma" {
  command = plan
  assert {
    condition = one([
      for key, grant in google_project_iam_member.app_cloudsql_client :
      { member = grant.member, role = grant.role, scope = one(grant.condition).expression } if key == "migration"
      ]) == {
      member = "serviceAccount:migration@example.test"
      role   = "roles/cloudsql.client"
      scope  = "resource.name == 'projects/principle-staging-202611/instances/principle-staging-prisma'"
    }
    error_message = "Grant the migration connector access only on the staging Prisma instance."
  }
}

run "runtime_can_read_its_own_secret" {
  command = plan
  assert {
    condition = one([
      for grant in google_secret_manager_secret_iam_member.prisma_runtime :
      { member = grant.member, role = grant.role, secret = grant.secret_id }
      ]) == {
      member = "serviceAccount:runtime@example.test"
      role   = "roles/secretmanager.secretAccessor"
      secret = "principle-staging-prisma-runtime-database-url"
    }
    error_message = "Give the runtime credential only to the runtime service account."
  }
}

run "migrator_can_read_its_own_secret" {
  command = plan
  assert {
    condition = one([
      for grant in google_secret_manager_secret_iam_member.migration_database :
      { member = grant.member, role = grant.role, secret = grant.secret_id }
      ]) == {
      member = "serviceAccount:migration@example.test"
      role   = "roles/secretmanager.secretAccessor"
      secret = "principle-staging-prisma-migration-database-url"
    }
    error_message = "Give the migration credential only to the migration service account."
  }
}

run "app_uses_runtime_identity" {
  command = plan
  assert {
    condition     = google_cloud_run_v2_service.app[0].template[0].service_account == "runtime@example.test"
    error_message = "Serve requests as the runtime identity."
  }
}

run "app_connects_to_prisma" {
  command = plan
  assert {
    condition = one([
      for item in google_cloud_run_v2_service.app[0].template[0].containers[0].env :
      item.value if item.name == "CLOUD_SQL_INSTANCE"
    ]) == "principle-staging-202611:us-central1:principle-staging-prisma"
    error_message = "The app must connect to the staging Prisma instance."
  }
}

run "app_uses_the_pinned_runtime_credential" {
  command = plan
  assert {
    condition = one([
      for item in google_cloud_run_v2_service.app[0].template[0].containers[0].env :
      one(item.value_source[0].secret_key_ref) if item.name == "DATABASE_URL"
      ]) == {
      secret  = "projects/819610010044/secrets/principle-staging-prisma-runtime-database-url"
      version = "7"
    }
    error_message = "Use the reviewed numeric project reference and runtime credential pin."
  }
}

run "app_requires_private_database_egress" {
  command = plan
  assert {
    condition     = google_cloud_run_v2_service.app[0].template[0].vpc_access[0].egress == "PRIVATE_RANGES_ONLY"
    error_message = "Route the app's private traffic through the VPC."
  }
}

run "app_requires_load_balancer_ingress" {
  command = plan
  assert {
    condition     = google_cloud_run_v2_service.app[0].ingress == "INGRESS_TRAFFIC_INTERNAL_LOAD_BALANCER"
    error_message = "The app must not accept direct internet ingress."
  }
}

run "startup_uses_the_health_endpoint" {
  command = plan
  assert {
    condition     = google_cloud_run_v2_service.app[0].template[0].containers[0].startup_probe[0].http_get[0].path == "/health"
    error_message = "Startup must use the schema-independent health endpoint."
  }
}

run "startup_allows_two_minutes" {
  command = plan
  assert {
    condition = (
      google_cloud_run_v2_service.app[0].template[0].containers[0].startup_probe[0].period_seconds *
      google_cloud_run_v2_service.app[0].template[0].containers[0].startup_probe[0].failure_threshold == 120
    )
    error_message = "Allow 120 seconds for startup."
  }
}

run "migration_uses_its_own_identity" {
  command = plan
  assert {
    condition     = google_cloud_run_v2_job.migration[0].template[0].template[0].service_account == "migration@example.test"
    error_message = "Run migrations under the migration identity."
  }
}

run "migration_connects_to_prisma" {
  command = plan
  assert {
    condition = one([
      for item in google_cloud_run_v2_job.migration[0].template[0].template[0].containers[0].env :
      item.value if item.name == "CLOUD_SQL_INSTANCE"
    ]) == "principle-staging-202611:us-central1:principle-staging-prisma"
    error_message = "Run migrations only on the staging Prisma instance."
  }
}

run "migration_uses_the_pinned_migrator_credential" {
  command = plan
  assert {
    condition = one([
      for item in google_cloud_run_v2_job.migration[0].template[0].template[0].containers[0].env :
      one(item.value_source[0].secret_key_ref) if item.name == "DATABASE_URL"
      ]) == {
      secret  = "principle-staging-prisma-migration-database-url"
      version = "5"
    }
    error_message = "Use the independent migration credential and its own pin."
  }
}

run "migration_requires_private_database_egress" {
  command = plan
  assert {
    condition     = google_cloud_run_v2_job.migration[0].template[0].template[0].vpc_access[0].egress == "PRIVATE_RANGES_ONLY"
    error_message = "Route the migration job's private traffic through the VPC."
  }
}

run "migration_uses_the_dedicated_tools_digest" {
  command = plan
  assert {
    condition     = google_cloud_run_v2_job.migration[0].template[0].template[0].containers[0].image == var.app_release.migration_image
    error_message = "Keep the migration job on its independent tools digest."
  }
}

run "migration_runs_as_a_single_task" {
  command = plan
  assert {
    condition     = google_cloud_run_v2_job.migration[0].template[0].task_count == 1
    error_message = "Migration must run as a single task."
  }
}

run "migration_never_retries_automatically" {
  command = plan
  assert {
    condition     = google_cloud_run_v2_job.migration[0].template[0].template[0].max_retries == 0
    error_message = "Migration must not retry automatically."
  }
}

run "smoke_uses_a_separate_identity" {
  command = plan
  assert {
    condition     = google_cloud_run_v2_job.smoke[0].template[0].template[0].service_account == "smoke@example.test"
    error_message = "Run smoke checks without the runtime or migration identity."
  }
}
