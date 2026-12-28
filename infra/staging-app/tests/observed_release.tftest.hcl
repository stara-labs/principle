mock_provider "google" {}

variables {
  network_name = "principle-staging-test"
  subnet_name  = "principle-staging-test-central"
  app_release  = jsondecode(file("tests/observed-release.json"))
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

run "reject_a_null_release" {
  command = plan
  variables {
    app_release = null
  }
  expect_failures = [var.app_release]
}

run "reject_missing_observations" {
  command = plan
  variables {
    app_release = merge(jsondecode(file("tests/observed-release.json")), { observed_release = null })
  }
  expect_failures = [var.app_release]
}

run "reject_an_unqualified_revision" {
  command = plan
  variables {
    app_release = merge(jsondecode(file("tests/observed-release.json")), {
      observed_release = merge(jsondecode(file("tests/observed-release.json")).observed_release, { revision = "latest" })
    })
  }
  expect_failures = [var.app_release]
}

run "reject_a_missing_client_version" {
  command = plan
  variables {
    app_release = merge(jsondecode(file("tests/observed-release.json")), {
      observed_release = merge(jsondecode(file("tests/observed-release.json")).observed_release, { smoke_gcloud_version = "" })
    })
  }
  expect_failures = [var.app_release]
}

# A stale release file must not silently discard an explicit target choice.
run "reject_a_request_for_the_retired_database" {
  command = plan
  variables {
    app_release = merge(jsondecode(file("tests/observed-release.json")), { runtime_transition = "original" })
  }
  expect_failures = [var.app_release]
}

run "reject_a_mutable_serving_image" {
  command = plan
  variables {
    app_release = merge(jsondecode(file("tests/observed-release.json")), {
      image = "us-central1-docker.pkg.dev/principle-staging-202611/staging-app-images/app:latest"
    })
  }
  expect_failures = [var.app_release]
}

run "reject_the_serving_image_for_migration" {
  command = plan
  variables {
    app_release = merge(jsondecode(file("tests/observed-release.json")), {
      migration_image = jsondecode(file("tests/observed-release.json")).image
    })
  }
  expect_failures = [var.app_release]
}

run "reject_a_mutable_migration_image" {
  command = plan
  variables {
    app_release = merge(jsondecode(file("tests/observed-release.json")), {
      migration_image = "us-central1-docker.pkg.dev/principle-staging-202611/staging-app-images/database-tools:latest"
    })
  }
  expect_failures = [var.app_release]
}

run "reject_a_missing_runtime_pin" {
  command = plan
  variables {
    app_release = merge(jsondecode(file("tests/observed-release.json")), { prisma_runtime_secret_version = null })
  }
  expect_failures = [var.app_release]
}

run "reject_a_mutable_runtime_pin" {
  command = plan
  variables {
    app_release = merge(jsondecode(file("tests/observed-release.json")), { prisma_runtime_secret_version = "latest" })
  }
  expect_failures = [var.app_release]
}

run "reject_a_zero_runtime_pin" {
  command = plan
  variables {
    app_release = merge(jsondecode(file("tests/observed-release.json")), { prisma_runtime_secret_version = "0" })
  }
  expect_failures = [var.app_release]
}

run "reject_a_missing_migration_pin" {
  command = plan
  variables {
    app_release = merge(jsondecode(file("tests/observed-release.json")), { prisma_migration_secret_version = null })
  }
  expect_failures = [var.app_release]
}

run "reject_a_mutable_migration_pin" {
  command = plan
  variables {
    app_release = merge(jsondecode(file("tests/observed-release.json")), { prisma_migration_secret_version = "latest" })
  }
  expect_failures = [var.app_release]
}

run "reject_a_zero_migration_pin" {
  command = plan
  variables {
    app_release = merge(jsondecode(file("tests/observed-release.json")), { prisma_migration_secret_version = "0" })
  }
  expect_failures = [var.app_release]
}
