mock_provider "google" {
  override_resource {
    target = google_project_iam_custom_role.panel_release
    values = { name = "projects/principle-staging-202611/roles/PrincipleStagePanelRelease" }
  }

  override_resource {
    target = google_service_account.release
    values = {
      name  = "projects/principle-staging-202611/serviceAccounts/release@example.test"
      email = "release@example.test"
    }
  }

  override_resource {
    target = google_service_account.runtime
    values = {
      name  = "projects/principle-staging-202611/serviceAccounts/panel@example.test"
      email = "panel@example.test"
    }
  }
}

variables {
  release                 = jsondecode(file("tests/paired-release.json")).panel
  enable_release_identity = true
}

run "panel_role_only_reads_and_updates_the_service" {
  command = plan
  assert {
    condition = toset(one(google_project_iam_custom_role.panel_release).permissions) == toset([
      "run.services.get", "run.services.update", "run.revisions.get"
    ])
    error_message = "Do not grant invoke, delete or IAM edits to the panel release."
  }
}

run "panel_grant_uses_the_restricted_role" {
  command = plan
  assert {
    condition     = one(google_cloud_run_v2_service_iam_member.deploy).role == "projects/principle-staging-202611/roles/PrincipleStagePanelRelease"
    error_message = "Bind the panel-specific role instead of a predefined deployment role."
  }
}

run "only_the_panel_release_account_gets_the_role" {
  command = plan
  assert {
    condition     = one(google_cloud_run_v2_service_iam_member.deploy).member == "serviceAccount:release@example.test"
    error_message = "Bind only the release identity."
  }
}

run "only_main_pushes_from_the_immutable_repository_subject_can_federate" {
  command = plan
  assert {
    condition = one(google_iam_workload_identity_pool_provider.admin).attribute_condition == join(" && ", [
      "assertion.repository_id == '1476797727'",
      "assertion.repository_owner_id == '293455507'",
      "assertion.sub == 'repo:stara-labs@293455507/principle@1476797727:environment:staging-admin-auto'",
      "assertion.environment == 'staging-admin-auto'",
      "assertion.ref == 'refs/heads/main'",
      "assertion.event_name == 'push'",
      "assertion.workflow_ref == 'stara-labs/principle/.github/workflows/staging-admin.yml@refs/heads/main'"
    ])
    error_message = "Require the protected environment, workflow and immutable GitHub IDs."
  }
}

run "the_federation_binding_matches_the_immutable_subject" {
  command = plan
  assert {
    condition     = one(google_service_account_iam_member.federation).member == "principal://iam.googleapis.com/projects/819610010044/locations/global/workloadIdentityPools/github-staging-admin/subject/repo:stara-labs@293455507/principle@1476797727:environment:staging-admin-auto"
    error_message = "Only the protected repository subject can assume the release account."
  }
}

run "manual_releases_omit_federation" {
  command = plan
  variables {
    enable_release_identity = false
  }
  assert {
    condition     = length(google_iam_workload_identity_pool.admin) == 0
    error_message = "Do not enable federation for manual panel releases."
  }
}
