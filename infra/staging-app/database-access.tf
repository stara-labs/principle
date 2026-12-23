resource "google_secret_manager_secret_iam_member" "runtime_database" {
  count = var.app_release == null ? 0 : 1

  secret_id = "principle-staging-app-runtime-database-url"
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.runtime.email}"
}

resource "google_secret_manager_secret_iam_member" "migration_database" {
  count = var.app_release == null ? 0 : 1

  secret_id = "principle-staging-prisma-migration-database-url"
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.migration.email}"
}

# Each login reaches one cluster. Preserve the serving binding through cutover.
resource "google_project_iam_member" "app_cloudsql_client" {
  for_each = var.app_release == null ? {} : {
    runtime = {
      email    = google_service_account.runtime.email
      instance = google_sql_database_instance.app.name
    }
    migration = {
      email    = google_service_account.migration.email
      instance = local.prisma_instance
    }
  }
  project = local.project
  role    = "roles/cloudsql.client"
  member  = "serviceAccount:${each.value.email}"

  condition {
    title      = "${each.value.instance}-instance-only"
    expression = "resource.name == 'projects/${local.project}/instances/${each.value.instance}'"
  }
}
