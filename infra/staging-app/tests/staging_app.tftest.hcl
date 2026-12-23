mock_provider "google" {}

variables {
  network_name = "principle-staging-test"
  subnet_name  = "principle-staging-test-central"
}

run "default_is_database_only" {
  command = plan

  assert {
    condition     = length(google_cloud_run_v2_service.app) == 0
    error_message = "Database bootstrap must not create the app service."
  }

  assert {
    condition     = length(google_cloud_run_v2_job.migration) == 0
    error_message = "Database bootstrap must not create the migration job."
  }

  assert {
    condition     = length(google_project_iam_member.app_cloudsql_client) == 0
    error_message = "Database bootstrap must not grant Cloud SQL client access."
  }

  assert {
    condition     = !google_sql_database_instance.app.settings[0].ip_configuration[0].ipv4_enabled
    error_message = "Staging PostgreSQL must have no public IP."
  }
}

run "release_keeps_app_private_and_migration_separate" {
  command = plan

  variables {
    app_release = {
      image                           = "us-central1-docker.pkg.dev/principle-staging-202611/staging-app-images/app@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
      migration_image                 = "us-central1-docker.pkg.dev/principle-staging-202611/staging-app-images/database-tools@sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
      runtime_db_secret_version       = "1"
      prisma_migration_secret_version = "2"
    }
  }

  assert {
    condition     = google_cloud_run_v2_job.migration[0].template[0].template[0].containers[0].image == var.app_release.migration_image
    error_message = "Migration must use the dedicated tools digest."
  }

  assert {
    condition     = toset(keys(google_project_iam_member.app_cloudsql_client)) == toset(["runtime", "migration"])
    error_message = "Only runtime and migration may receive database client bindings."
  }

  assert {
    condition = alltrue([
      for binding in google_project_iam_member.app_cloudsql_client : binding.role == "roles/cloudsql.client"
    ])
    error_message = "Each database client binding must use the Cloud SQL client role."
  }

  assert {
    condition     = google_project_iam_member.app_cloudsql_client["runtime"].condition[0].expression == "resource.name == 'projects/principle-staging-202611/instances/principle-staging-app'"
    error_message = "Keep the original runtime bound only to the serving cluster."
  }

  assert {
    condition     = google_project_iam_member.app_cloudsql_client["migration"].condition[0].expression == "resource.name == 'projects/principle-staging-202611/instances/principle-staging-prisma'"
    error_message = "Connect the migrator only to the Prisma replacement."
  }

  assert {
    condition = one([
      for item in google_cloud_run_v2_job.migration[0].template[0].template[0].containers[0].env :
      item.value if item.name == "CLOUD_SQL_INSTANCE"
    ]) == "principle-staging-202611:us-central1:principle-staging-prisma"
    error_message = "Run Prisma against the replacement cluster only."
  }

  assert {
    condition     = google_secret_manager_secret_iam_member.migration_database[0].secret_id == "principle-staging-prisma-migration-database-url"
    error_message = "The migration identity must use a separate secret without legacy versions."
  }

  assert {
    condition = one([
      for item in google_cloud_run_v2_job.migration[0].template[0].template[0].containers[0].env :
      item.value_source[0].secret_key_ref[0].version if item.name == "DATABASE_URL"
    ]) == "2"
    error_message = "Use the reviewed Prisma migration credential version."
  }

  assert {
    condition     = google_cloud_run_v2_service.app[0].ingress == "INGRESS_TRAFFIC_INTERNAL_LOAD_BALANCER"
    error_message = "The app must not accept direct internet ingress."
  }

  assert {
    condition     = google_cloud_run_v2_service.app[0].template[0].containers[0].startup_probe[0].http_get[0].path == "/health"
    error_message = "Startup must use the schema-independent health endpoint."
  }

  assert {
    condition = (
      google_cloud_run_v2_service.app[0].template[0].containers[0].startup_probe[0].period_seconds *
      google_cloud_run_v2_service.app[0].template[0].containers[0].startup_probe[0].failure_threshold == 120
    )
    error_message = "Allow 120 seconds for startup."
  }

  assert {
    condition     = google_cloud_run_v2_job.migration[0].template[0].task_count == 1
    error_message = "Migration must run as a single task."
  }

  assert {
    condition     = google_cloud_run_v2_job.migration[0].template[0].template[0].max_retries == 0
    error_message = "Migration must not retry automatically."
  }
}

run "rejects_mutable_image" {
  command = plan

  variables {
    app_release = {
      image                           = "us-central1-docker.pkg.dev/principle-staging-202611/staging-app-images/app:latest"
      migration_image                 = "us-central1-docker.pkg.dev/principle-staging-202611/staging-app-images/database-tools@sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
      runtime_db_secret_version       = "1"
      prisma_migration_secret_version = "2"
    }
  }

  expect_failures = [var.app_release]
}

run "rejects_serving_image_for_migration" {
  command = plan

  variables {
    app_release = {
      image                           = "us-central1-docker.pkg.dev/principle-staging-202611/staging-app-images/app@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
      migration_image                 = "us-central1-docker.pkg.dev/principle-staging-202611/staging-app-images/app@sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
      runtime_db_secret_version       = "1"
      prisma_migration_secret_version = "2"
    }
  }

  expect_failures = [var.app_release]
}
