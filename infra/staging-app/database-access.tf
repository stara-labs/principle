locals {
  prisma_runtime_secret = "principle-staging-prisma-runtime-database-url"
  prisma_connection     = "${local.project}:${local.region}:${local.prisma_instance}"
}

# Preserve the indexed secret bindings and per-principal connector keys.
resource "google_secret_manager_secret_iam_member" "prisma_runtime" {
  count = 1

  secret_id = local.prisma_runtime_secret
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.runtime.email}"
}

resource "google_secret_manager_secret_iam_member" "migration_database" {
  count = 1

  secret_id = "principle-staging-prisma-migration-database-url"
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.migration.email}"
}

resource "google_project_iam_member" "app_cloudsql_client" {
  for_each = {
    prisma_runtime = google_service_account.runtime.email
    migration      = google_service_account.migration.email
  }
  project = local.project
  role    = "roles/cloudsql.client"
  member  = "serviceAccount:${each.value}"

  condition {
    title      = "${local.prisma_instance}-instance-only"
    expression = "resource.name == 'projects/${local.project}/instances/${local.prisma_instance}'"
  }
}
