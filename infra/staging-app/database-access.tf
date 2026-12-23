locals {
  runtime_phase    = try(var.app_release.runtime_transition, "bootstrap")
  original_stopped = contains(["stopped", "bound", "prisma"], local.runtime_phase)
  original_access  = local.runtime_phase == "original"
  prisma_access    = contains(["bound", "prisma"], local.runtime_phase)

  original_runtime_secret = "principle-staging-app-runtime-database-url"
  prisma_runtime_secret   = "principle-staging-prisma-runtime-database-url"

  # Reconcile the replacement template only after reading back its cold
  # revision. Access-only plans must leave the old revision untouched.
  runtime_target = local.runtime_phase == "prisma" ? {
    instance = "${local.project}:${local.region}:${local.prisma_instance}"
    # Preserve the observed project number. Changing the alias to the
    # equivalent project ID would unnecessarily revise the serving template.
    secret  = "projects/819610010044/secrets/${local.prisma_runtime_secret}"
    version = var.app_release.prisma_runtime_secret_version
    } : {
    instance = google_sql_database_instance.app.connection_name
    secret   = "projects/${local.project}/secrets/${local.original_runtime_secret}"
    version  = try(var.app_release.runtime_db_secret_version, null)
  }
}

resource "google_secret_manager_secret_iam_member" "runtime_database" {
  count = local.original_access ? 1 : 0

  secret_id = local.original_runtime_secret
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.runtime.email}"
}

resource "google_secret_manager_secret_iam_member" "prisma_runtime" {
  count = local.prisma_access ? 1 : 0

  secret_id = local.prisma_runtime_secret
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.runtime.email}"
}

resource "google_secret_manager_secret_iam_member" "migration_database" {
  count = var.app_release == null ? 0 : 1

  secret_id = "principle-staging-prisma-migration-database-url"
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.migration.email}"
}

# The disconnected plan removes the old grants before either new grant.
resource "google_project_iam_member" "app_cloudsql_client" {
  for_each = merge(
    local.original_access ? {
      runtime = {
        email    = google_service_account.runtime.email
        instance = google_sql_database_instance.app.name
      }
    } : {},
    local.prisma_access ? {
      prisma_runtime = {
        email    = google_service_account.runtime.email
        instance = local.prisma_instance
      }
    } : {},
    var.app_release == null ? {} : {
      migration = {
        email    = google_service_account.migration.email
        instance = local.prisma_instance
      }
    }
  )
  project = local.project
  role    = "roles/cloudsql.client"
  member  = "serviceAccount:${each.value.email}"

  condition {
    title      = "${each.value.instance}-instance-only"
    expression = "resource.name == 'projects/${local.project}/instances/${each.value.instance}'"
  }
}
