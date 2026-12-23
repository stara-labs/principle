mock_provider "google" {
  override_resource {
    target = google_sql_database_instance.app
    values = { connection_name = "principle-staging-202611:us-central1:principle-staging-app" }
  }

  override_resource {
    target = google_service_account.runtime
    values = { email = "runtime@example.test" }
  }
}

# Different pins make a migration/runtime or old/new mix-up observable.
variables {
  network_name = "principle-staging-test"
  subnet_name  = "principle-staging-test-central"
  app_release  = jsondecode(file("tests/observed-release.json"))
}

run "default_grants_only_the_original_runtime_secret" {
  command = plan
  assert {
    condition = [
      for grant in concat(
        google_secret_manager_secret_iam_member.runtime_database,
        google_secret_manager_secret_iam_member.prisma_runtime
      ) :
      grant.secret_id
    ] == ["principle-staging-app-runtime-database-url"]
    error_message = "An ordinary release must keep only the original runtime credential grant."
  }
}

run "disconnected_leaves_only_the_migration_connector" {
  command = plan
  variables {
    app_release = merge(jsondecode(file("tests/observed-release.json")), { runtime_transition = "disconnected" })
  }
  assert {
    condition     = toset(keys(google_project_iam_member.app_cloudsql_client)) == toset(["migration"])
    error_message = "Remove all runtime connector grants before binding the replacement."
  }
}

run "disconnected_grants_neither_runtime_secret" {
  command = plan
  variables {
    app_release = merge(jsondecode(file("tests/observed-release.json")), { runtime_transition = "disconnected" })
  }
  assert {
    condition = length(concat(
      google_secret_manager_secret_iam_member.runtime_database,
      google_secret_manager_secret_iam_member.prisma_runtime
    )) == 0
    error_message = "The runtime must have no credential grant while disconnected."
  }
}

run "disconnected_preserves_the_original_instance" {
  command = plan
  variables {
    app_release = merge(jsondecode(file("tests/observed-release.json")), { runtime_transition = "disconnected" })
  }
  assert {
    condition = one([
      for item in google_cloud_run_v2_service.app[0].template[0].containers[0].env :
      item.value if item.name == "CLOUD_SQL_INSTANCE"
    ]) == "principle-staging-202611:us-central1:principle-staging-app"
    error_message = "Removing grants must leave the original connection in the service template."
  }
}

run "disconnected_preserves_the_original_secret_reference" {
  command = plan
  variables {
    app_release = merge(jsondecode(file("tests/observed-release.json")), { runtime_transition = "disconnected" })
  }
  assert {
    condition = one([
      for item in google_cloud_run_v2_service.app[0].template[0].containers[0].env :
      one(item.value_source[0].secret_key_ref) if item.name == "DATABASE_URL"
    ]) == { secret = "projects/principle-staging-202611/secrets/principle-staging-app-runtime-database-url", version = "3" }
    error_message = "The old credential reference must survive removal of its IAM grant."
  }
}

run "disconnected_original_activation_policy" {
  command = plan
  variables {
    app_release = merge(jsondecode(file("tests/observed-release.json")), { runtime_transition = "disconnected" })
  }
  assert {
    condition     = google_sql_database_instance.app.settings[0].activation_policy == "ALWAYS"
    error_message = "The disconnected phase requires the original database policy to be ALWAYS."
  }
}

run "stopped_original_activation_policy" {
  command = plan
  variables {
    app_release = merge(jsondecode(file("tests/observed-release.json")), { runtime_transition = "stopped" })
  }
  assert {
    condition     = google_sql_database_instance.app.settings[0].activation_policy == "NEVER"
    error_message = "The stopped phase requires the original database policy to be NEVER."
  }
}

run "bound_original_activation_policy" {
  command = plan
  variables {
    app_release = merge(jsondecode(file("tests/observed-release.json")), { runtime_transition = "bound", prisma_runtime_secret_version = "7" })
  }
  assert {
    condition     = google_sql_database_instance.app.settings[0].activation_policy == "NEVER"
    error_message = "The bound phase requires the original database policy to be NEVER."
  }
}

run "prisma_original_activation_policy" {
  command = plan
  variables {
    app_release = merge(jsondecode(file("tests/observed-release.json")), { runtime_transition = "prisma", prisma_runtime_secret_version = "7" })
  }
  assert {
    condition     = google_sql_database_instance.app.settings[0].activation_policy == "NEVER"
    error_message = "The prisma phase requires the original database policy to be NEVER."
  }
}

run "stopping_does_not_restore_a_runtime_connector" {
  command = plan
  variables {
    app_release = merge(jsondecode(file("tests/observed-release.json")), { runtime_transition = "stopped" })
  }
  assert {
    condition     = toset(keys(google_project_iam_member.app_cloudsql_client)) == toset(["migration"])
    error_message = "Keep only the migrator connector while stopping the old instance."
  }
}

run "stopping_does_not_restore_a_runtime_secret" {
  command = plan
  variables {
    app_release = merge(jsondecode(file("tests/observed-release.json")), { runtime_transition = "stopped" })
  }
  assert {
    condition     = length(google_secret_manager_secret_iam_member.runtime_database) + length(google_secret_manager_secret_iam_member.prisma_runtime) == 0
    error_message = "Keep both runtime credentials inaccessible while stopping the old instance."
  }
}

run "bound_replaces_the_runtime_connector_without_overlap" {
  command = plan
  variables {
    app_release = merge(jsondecode(file("tests/observed-release.json")), {
      runtime_transition            = "bound"
      prisma_runtime_secret_version = "7"
    })
  }
  assert {
    condition     = toset(keys(google_project_iam_member.app_cloudsql_client)) == toset(["migration", "prisma_runtime"])
    error_message = "Keep the migration connector and add only the replacement runtime connector."
  }
}

run "bound_scopes_the_runtime_connector_to_the_replacement" {
  command = plan
  variables {
    app_release = merge(jsondecode(file("tests/observed-release.json")), {
      runtime_transition            = "bound"
      prisma_runtime_secret_version = "7"
    })
  }
  assert {
    condition = {
      member = "serviceAccount:runtime@example.test"
      role   = "roles/cloudsql.client"
      scope  = "resource.name == 'projects/principle-staging-202611/instances/principle-staging-prisma'"
      } == one([
        for key, grant in google_project_iam_member.app_cloudsql_client :
        { member = grant.member, role = grant.role, scope = grant.condition[0].expression } if key == "prisma_runtime"
    ])
    error_message = "Bind the runtime identity as a connector client only on the replacement instance."
  }
}

run "bound_grants_only_the_replacement_runtime_secret" {
  command = plan
  variables {
    app_release = merge(jsondecode(file("tests/observed-release.json")), {
      runtime_transition            = "bound"
      prisma_runtime_secret_version = "7"
    })
  }
  assert {
    condition = [{
      member = "serviceAccount:runtime@example.test"
      role   = "roles/secretmanager.secretAccessor"
      secret = "principle-staging-prisma-runtime-database-url"
      }] == [
      for grant in concat(
        google_secret_manager_secret_iam_member.runtime_database,
        google_secret_manager_secret_iam_member.prisma_runtime
      ) :
      { member = grant.member, role = grant.role, secret = grant.secret_id }
    ]
    error_message = "The only runtime credential grant must be read access to its replacement secret."
  }
}

run "bound_waits_for_the_new_revision_before_changing_instance" {
  command = plan
  variables {
    app_release = merge(jsondecode(file("tests/observed-release.json")), {
      runtime_transition            = "bound"
      prisma_runtime_secret_version = "7"
    })
  }
  assert {
    condition = one([
      for item in google_cloud_run_v2_service.app[0].template[0].containers[0].env :
      item.value if item.name == "CLOUD_SQL_INSTANCE"
    ]) == "principle-staging-202611:us-central1:principle-staging-app"
    error_message = "The old customer image must never be directed to the replacement."
  }
}

run "bound_waits_for_the_new_revision_before_changing_credentials" {
  command = plan
  variables {
    app_release = merge(jsondecode(file("tests/observed-release.json")), {
      runtime_transition            = "bound"
      prisma_runtime_secret_version = "7"
    })
  }
  assert {
    condition = one([
      for item in google_cloud_run_v2_service.app[0].template[0].containers[0].env :
      one(item.value_source[0].secret_key_ref) if item.name == "DATABASE_URL"
    ]) == { secret = "projects/principle-staging-202611/secrets/principle-staging-app-runtime-database-url", version = "3" }
    error_message = "Granting replacement access must leave the original credential reference in the old template."
  }
}

run "prisma_keeps_the_original_connector_revoked" {
  command = plan
  variables {
    app_release = merge(jsondecode(file("tests/observed-release.json")), {
      runtime_transition            = "prisma"
      prisma_runtime_secret_version = "7"
    })
  }
  assert {
    condition     = toset(keys(google_project_iam_member.app_cloudsql_client)) == toset(["migration", "prisma_runtime"])
    error_message = "Reconciling the new revision must retain only the two replacement connector grants."
  }
}

run "prisma_keeps_the_original_secret_revoked" {
  command = plan
  variables {
    app_release = merge(jsondecode(file("tests/observed-release.json")), {
      runtime_transition            = "prisma"
      prisma_runtime_secret_version = "7"
    })
  }
  assert {
    condition = [
      for grant in concat(
        google_secret_manager_secret_iam_member.runtime_database,
        google_secret_manager_secret_iam_member.prisma_runtime
      ) :
      grant.secret_id
    ] == ["principle-staging-prisma-runtime-database-url"]
    error_message = "Reconciling the new revision must retain only the replacement runtime credential grant."
  }
}

run "prisma_reconciles_the_replacement_instance" {
  command = plan
  variables {
    app_release = merge(jsondecode(file("tests/observed-release.json")), {
      runtime_transition            = "prisma"
      prisma_runtime_secret_version = "7"
    })
  }
  assert {
    condition = one([
      for item in google_cloud_run_v2_service.app[0].template[0].containers[0].env :
      item.value if item.name == "CLOUD_SQL_INSTANCE"
    ]) == "principle-staging-202611:us-central1:principle-staging-prisma"
    error_message = "The qualified service must use the replacement instance."
  }
}

run "prisma_reconciles_the_replacement_runtime_pin" {
  command = plan
  variables {
    app_release = merge(jsondecode(file("tests/observed-release.json")), {
      runtime_transition            = "prisma"
      prisma_runtime_secret_version = "7"
    })
  }
  assert {
    condition = one([
      for item in google_cloud_run_v2_service.app[0].template[0].containers[0].env :
      one(item.value_source[0].secret_key_ref) if item.name == "DATABASE_URL"
    ]) == { secret = "projects/819610010044/secrets/principle-staging-prisma-runtime-database-url", version = "7" }
    error_message = "The new revision must select the replacement runtime credential and its own version."
  }
}

run "reject_an_unknown_transition" {
  command = plan
  variables {
    app_release = merge(jsondecode(file("tests/observed-release.json")), { runtime_transition = "prepare" })
  }
  expect_failures = [var.app_release]
}

run "reject_a_replacement_pin_on_an_ordinary_release" {
  command = plan
  variables {
    app_release = merge(jsondecode(file("tests/observed-release.json")), { prisma_runtime_secret_version = "7" })
  }
  expect_failures = [var.app_release]
}

run "reject_disconnect_without_an_observed_release" {
  command = plan
  variables {
    app_release = merge(jsondecode(file("tests/observed-release.json")), {
      runtime_transition = "disconnected"
      observed_release   = null
    })
  }
  expect_failures = [var.app_release]
}

run "reject_a_replacement_pin_while_disconnected" {
  command = plan
  variables {
    app_release = merge(jsondecode(file("tests/observed-release.json")), {
      runtime_transition            = "disconnected"
      prisma_runtime_secret_version = "7"
    })
  }
  expect_failures = [var.app_release]
}

run "reject_binding_without_an_observed_release" {
  command = plan
  variables {
    app_release = merge(jsondecode(file("tests/observed-release.json")), {
      runtime_transition            = "bound"
      prisma_runtime_secret_version = "7"
      observed_release              = null
    })
  }
  expect_failures = [var.app_release]
}

run "reject_binding_without_a_replacement_pin" {
  command = plan
  variables {
    app_release = merge(jsondecode(file("tests/observed-release.json")), { runtime_transition = "bound" })
  }
  expect_failures = [var.app_release]
}

run "reject_reconciliation_without_an_observed_release" {
  command = plan
  variables {
    app_release = merge(jsondecode(file("tests/observed-release.json")), {
      runtime_transition            = "prisma"
      prisma_runtime_secret_version = "7"
      observed_release              = null
    })
  }
  expect_failures = [var.app_release]
}

run "reject_a_mutable_replacement_pin" {
  command = plan
  variables {
    app_release = merge(jsondecode(file("tests/observed-release.json")), {
      runtime_transition            = "prisma"
      prisma_runtime_secret_version = "latest"
    })
  }
  expect_failures = [var.app_release]
}

run "reject_a_zero_replacement_pin" {
  command = plan
  variables {
    app_release = merge(jsondecode(file("tests/observed-release.json")), {
      runtime_transition            = "prisma"
      prisma_runtime_secret_version = "0"
    })
  }
  expect_failures = [var.app_release]
}

run "keep_protection_without_clearance" {
  command = plan
  variables {
    app_release = merge(jsondecode(file("tests/observed-release.json")), { runtime_transition = "prisma", prisma_runtime_secret_version = "7" })
  }
  assert {
    condition     = google_sql_database_instance.app.deletion_protection
    error_message = "The replacement cutover does not release source protection."
  }
}

run "stop_without_cutover_cannot_release_protection" {
  command = plan
  variables {
    app_release                 = merge(jsondecode(file("tests/observed-release.json")), { runtime_transition = "stopped" })
    release_original_protection = true
  }
  expect_failures = [google_sql_database_instance.app]
}

run "original_stays_stopped" {
  command = plan
  variables {
    app_release                 = merge(jsondecode(file("tests/observed-release.json")), { runtime_transition = "prisma", prisma_runtime_secret_version = "7" })
    release_original_protection = true
  }
  assert {
    condition     = google_sql_database_instance.app.settings[0].activation_policy == "NEVER"
    error_message = "Source retirement failed: original_stays_stopped."
  }
}

run "release_provider_protection" {
  command = plan
  variables {
    app_release                 = merge(jsondecode(file("tests/observed-release.json")), { runtime_transition = "prisma", prisma_runtime_secret_version = "7" })
    release_original_protection = true
  }
  assert {
    condition     = !google_sql_database_instance.app.deletion_protection
    error_message = "Source retirement failed: release_provider_protection."
  }
}

run "release_api_protection" {
  command = plan
  variables {
    app_release                 = merge(jsondecode(file("tests/observed-release.json")), { runtime_transition = "prisma", prisma_runtime_secret_version = "7" })
    release_original_protection = true
  }
  assert {
    condition     = !google_sql_database_instance.app.settings[0].deletion_protection_enabled
    error_message = "Source retirement failed: release_api_protection."
  }
}
