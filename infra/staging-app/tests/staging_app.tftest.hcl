mock_provider "google" {}

variables {
  network_name = "principle-staging-test"
  subnet_name  = "principle-staging-test-central"
}

run "default_is_database_only" {
  command = plan

  assert {
    condition     = length(google_cloud_run_v2_service.app) == 0 && length(google_cloud_run_v2_job.migration) == 0 && length(google_project_iam_member.app_cloudsql_client) == 0
    error_message = "The bootstrap plan must not create workloads."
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
      image                       = "us-central1-docker.pkg.dev/principle-staging-202611/staging-app-images/app@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
      migration_image             = "us-central1-docker.pkg.dev/principle-staging-202611/staging-app-images/database-tools@sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
      runtime_db_secret_version   = "1"
      migration_db_secret_version = "2"
    }
  }

  assert {
    condition     = google_cloud_run_v2_job.migration[0].template[0].template[0].containers[0].image == var.app_release.migration_image
    error_message = "Migration must use the dedicated tools digest."
  }

  assert {
    condition = toset(keys(google_project_iam_member.app_cloudsql_client)) == toset(["runtime", "migration"]) && alltrue([
      for binding in google_project_iam_member.app_cloudsql_client : binding.role == "roles/cloudsql.client" &&
      binding.condition[0].expression == "resource.name == 'projects/principle-staging-202611/instances/principle-staging-app'"
    ])
    error_message = "Only runtime and migration may connect to the one staging instance."
  }

  assert {
    condition     = google_cloud_run_v2_service.app[0].ingress == "INGRESS_TRAFFIC_INTERNAL_LOAD_BALANCER"
    error_message = "The app must not accept direct internet ingress."
  }

  assert {
    condition     = google_cloud_run_v2_service.app[0].template[0].containers[0].startup_probe[0].http_get[0].path == "/health" && google_cloud_run_v2_service.app[0].template[0].containers[0].startup_probe[0].period_seconds * google_cloud_run_v2_service.app[0].template[0].containers[0].startup_probe[0].failure_threshold == 120
    error_message = "Allow 120 seconds for startup without depending on the application schema."
  }

  assert {
    condition     = google_cloud_run_v2_job.migration[0].template[0].task_count == 1 && google_cloud_run_v2_job.migration[0].template[0].template[0].max_retries == 0
    error_message = "Migration must be explicit and single-task, without automatic retry."
  }
}

run "rejects_mutable_image" {
  command = plan

  variables {
    app_release = {
      image                       = "us-central1-docker.pkg.dev/principle-staging-202611/staging-app-images/app:latest"
      migration_image             = "us-central1-docker.pkg.dev/principle-staging-202611/staging-app-images/database-tools@sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
      runtime_db_secret_version   = "1"
      migration_db_secret_version = "2"
    }
  }

  expect_failures = [var.app_release]
}

run "rejects_serving_image_for_migration" {
  command = plan

  variables {
    app_release = {
      image                       = "us-central1-docker.pkg.dev/principle-staging-202611/staging-app-images/app@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
      migration_image             = "us-central1-docker.pkg.dev/principle-staging-202611/staging-app-images/app@sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
      runtime_db_secret_version   = "1"
      migration_db_secret_version = "2"
    }
  }

  expect_failures = [var.app_release]
}
