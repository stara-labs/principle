mock_provider "google" {}

variables {
  network_name = "principle-staging-test"
  subnet_name  = "principle-staging-test-central"
  app_release = {
    image                           = "us-central1-docker.pkg.dev/principle-staging-202611/staging-app-images/app@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
    migration_image                 = "us-central1-docker.pkg.dev/principle-staging-202611/staging-app-images/database-tools@sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
    runtime_db_secret_version       = "1"
    prisma_migration_secret_version = "2"
    observed_release = {
      revision                 = "principle-staging-app-123-1"
      service_gcloud_version   = "100.0.1"
      migration_gcloud_version = "99.1.2"
      smoke_gcloud_version     = "100.0.2"
    }
  }
}

run "preserve_the_serving_revision" {
  command = plan
  assert {
    condition     = google_cloud_run_v2_service.app[0].template[0].revision == "principle-staging-app-123-1"
    error_message = "Planning must preserve the verified serving revision."
  }
}

run "preserve_the_service_client" {
  command = plan
  assert {
    condition     = google_cloud_run_v2_service.app[0].client_version == "100.0.1"
    error_message = "Use the service's observed gcloud version."
  }
}

run "preserve_the_migration_client" {
  command = plan
  assert {
    condition     = google_cloud_run_v2_job.migration[0].client_version == "99.1.2"
    error_message = "The migration job can be older than the service."
  }
}

run "preserve_the_smoke_client" {
  command = plan
  assert {
    condition     = google_cloud_run_v2_job.smoke[0].client_version == "100.0.2"
    error_message = "Use the smoke job's observed gcloud version."
  }
}

run "reject_an_unqualified_revision" {
  command = plan
  variables {
    app_release = {
      image                           = "us-central1-docker.pkg.dev/principle-staging-202611/staging-app-images/app@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
      migration_image                 = "us-central1-docker.pkg.dev/principle-staging-202611/staging-app-images/database-tools@sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
      runtime_db_secret_version       = "1"
      prisma_migration_secret_version = "2"
      observed_release = {
        revision                 = "latest"
        service_gcloud_version   = "100.0.1"
        migration_gcloud_version = "99.1.2"
        smoke_gcloud_version     = "100.0.2"
      }
    }
  }
  expect_failures = [var.app_release]
}

run "reject_a_missing_client_version" {
  command = plan
  variables {
    app_release = {
      image                           = "us-central1-docker.pkg.dev/principle-staging-202611/staging-app-images/app@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
      migration_image                 = "us-central1-docker.pkg.dev/principle-staging-202611/staging-app-images/database-tools@sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
      runtime_db_secret_version       = "1"
      prisma_migration_secret_version = "2"
      observed_release = {
        revision                 = "principle-staging-app-123-1"
        service_gcloud_version   = "100.0.1"
        migration_gcloud_version = "99.1.2"
        smoke_gcloud_version     = ""
      }
    }
  }
  expect_failures = [var.app_release]
}
