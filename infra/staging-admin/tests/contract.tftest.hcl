# Distinct mock identities and pins make a swapped binding visible.
mock_provider "google" {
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

  override_resource {
    target = google_service_account.issuer
    values = { email = "issuer@example.test" }
  }

  override_resource {
    target = google_secret_manager_secret.issuer
    values = { id = "projects/principle-staging-202611/secrets/staging-admin-identity-config" }
  }
}

variables {
  operator_notification_channel = "projects/principle-staging-202611/notificationChannels/1234"
  enable_release_identity       = true
  release                       = jsondecode(file("tests/paired-release.json")).panel
  issuer_bootstrap              = true
  issuer_release                = jsondecode(file("tests/paired-release.json")).issuer
  operators                     = ["user:example@stara.co"]
}

# The panel keeps its original runtime and release boundaries.
run "panel_uses_connector_role" {
  command = plan
  assert {
    condition     = google_project_iam_member.sql[0].role == "roles/cloudsql.client"
    error_message = "Limit the operator runtime to the connector role."
  }
}

run "panel_connector_targets_only_the_replacement" {
  command = plan
  assert {
    condition     = google_project_iam_member.sql[0].condition[0].expression == "resource.name == 'projects/principle-staging-202611/instances/principle-staging-prisma'"
    error_message = "Scope the panel connector to the replacement instance only."
  }
}

run "panel_disables_default_url" {
  command = plan
  assert {
    condition     = google_cloud_run_v2_service.admin[0].default_uri_disabled
    error_message = "Disable the default panel URL."
  }
}

run "panel_requires_load_balancer" {
  command = plan
  assert {
    condition     = google_cloud_run_v2_service.admin[0].ingress == "INGRESS_TRAFFIC_INTERNAL_LOAD_BALANCER"
    error_message = "Require load balancer ingress for the panel."
  }
}

run "panel_requires_private_egress" {
  command = plan
  assert {
    condition     = google_cloud_run_v2_service.admin[0].template[0].vpc_access[0].egress == "PRIVATE_RANGES_ONLY"
    error_message = "Require private egress on the panel."
  }
}

run "panel_keeps_its_config_version" {
  command = plan
  assert {
    condition     = google_cloud_run_v2_service.admin[0].template[0].volumes[0].secret[0].items[0].version == "1"
    error_message = "Pin the panel config version independently from the issuer."
  }
}

# A closed release starts both services without enabling automated delivery.
run "closed_release_omits_runtime_attachment" {
  command = plan
  variables {
    enable_release_identity = false
    operators               = []
  }
  assert {
    condition     = length(google_service_account_iam_member.attach) == 0
    error_message = "The release account must not act as the panel runtime while automation is disabled."
  }
}

run "closed_release_omits_deployment_grant" {
  command = plan
  variables {
    enable_release_identity = false
    operators               = []
  }
  assert {
    condition     = length(google_cloud_run_v2_service_iam_member.deploy) == 0
    error_message = "The release account must not manage or invoke the panel while automation is disabled."
  }
}

run "panel_release_only_attaches_panel_runtime" {
  command = plan
  assert {
    condition     = one(google_service_account_iam_member.attach).service_account_id == google_service_account.runtime.name
    error_message = "The release identity must attach only the panel runtime."
  }
}

run "panel_deployment_grant_stays_on_panel" {
  command = plan
  assert {
    condition     = one(google_cloud_run_v2_service_iam_member.deploy).name == "principle-staging-admin"
    error_message = "Do not allow the automatic panel workflow to deploy the issuer."
  }
}

# Check the issuer service independently from the panel.
run "issuer_disables_default_url" {
  command = plan
  assert {
    condition     = one(google_cloud_run_v2_service.issuer).default_uri_disabled
    error_message = "Disable the issuer default URL."
  }
}

run "issuer_requires_load_balancer" {
  command = plan
  assert {
    condition     = one(google_cloud_run_v2_service.issuer).ingress == "INGRESS_TRAFFIC_INTERNAL_LOAD_BALANCER"
    error_message = "Require load balancer ingress for the issuer."
  }
}

run "issuer_uses_approved_image" {
  command = plan
  assert {
    condition     = google_cloud_run_v2_service.issuer[0].template[0].containers[0].image == var.issuer_release.image
    error_message = "Use the reviewed identity image digest independently from the panel."
  }
}

run "issuer_requires_private_egress" {
  command = plan
  assert {
    condition     = google_cloud_run_v2_service.issuer[0].template[0].vpc_access[0].egress == "PRIVATE_RANGES_ONLY"
    error_message = "Require private egress on the issuer."
  }
}

run "issuer_probes_tcp_without_a_login" {
  command = plan
  assert {
    condition     = one(google_cloud_run_v2_service.issuer[0].template[0].containers[0].startup_probe).tcp_socket[0].port == 8080
    error_message = "Probe only the listening issuer socket during startup."
  }
}

run "issuer_selects_staging" {
  command = plan
  assert {
    condition     = [for item in google_cloud_run_v2_service.issuer[0].template[0].containers[0].env : item.value if item.name == "OPERATOR_ENV"] == ["staging"]
    error_message = "Select the staging identity profile explicitly."
  }
}

run "issuer_uses_dedicated_identity" {
  command = plan
  assert {
    condition     = google_cloud_run_v2_service.issuer[0].template[0].service_account == "issuer@example.test"
    error_message = "Run sign-in as the dedicated issuer."
  }
}

run "issuer_mounts_own_secret" {
  command = plan
  assert {
    condition     = one(google_cloud_run_v2_service.issuer[0].template[0].volumes).secret[0].secret == "staging-admin-identity-config"
    error_message = "Mount only the issuer configuration secret."
  }
}

run "issuer_pins_config_version" {
  command = plan
  assert {
    condition     = one(google_cloud_run_v2_service.issuer[0].template[0].volumes[0].secret[0].items).version == "7"
    error_message = "Pin the independent issuer config version."
  }
}

run "issuer_mount_uses_its_secret_volume" {
  command = plan
  assert {
    condition     = one(google_cloud_run_v2_service.issuer[0].template[0].containers[0].volume_mounts).name == one(google_cloud_run_v2_service.issuer[0].template[0].volumes).name
    error_message = "Connect the issuer config mount to its own secret volume."
  }
}

run "issuer_reads_expected_config_file" {
  command = plan
  assert {
    condition = join("/", [
      one(google_cloud_run_v2_service.issuer[0].template[0].containers[0].volume_mounts).mount_path,
      one(google_cloud_run_v2_service.issuer[0].template[0].volumes[0].secret[0].items).path
    ]) == "/var/run/operator-identity/config.json"
    error_message = "The mounted config path must match the issuer entry point."
  }
}

run "issuer_can_read_only_its_config" {
  command = plan
  assert {
    condition = [for grant in google_secret_manager_secret_iam_member.issuer : {
      secret = grant.secret_id, member = grant.member, role = grant.role
      }] == [{
      secret = "projects/principle-staging-202611/secrets/staging-admin-identity-config"
      member = "serviceAccount:issuer@example.test"
      role   = "roles/secretmanager.secretAccessor"
    }]
    error_message = "Limit the issuer secret grant to the issuer runtime."
  }
}

run "panel_keeps_its_separate_config_grant" {
  command = plan
  assert {
    condition = [for grant in google_secret_manager_secret_iam_member.config : {
      secret = grant.secret_id, member = grant.member
      }] == [{
      secret = google_secret_manager_secret.config.id
      member = "serviceAccount:panel@example.test"
    }]
    error_message = "Keep the panel config grant scoped to its own runtime."
  }
}

run "issuer_connector_scoped_to_replacement" {
  command = plan
  assert {
    condition = [for grant in google_project_iam_member.issuer : {
      member = grant.member, role = grant.role, scope = one(grant.condition).expression
      }] == [{
      member = "serviceAccount:issuer@example.test"
      role   = "roles/cloudsql.client"
      scope  = "resource.name == 'projects/principle-staging-202611/instances/principle-staging-prisma'"
    }]
    error_message = "Only grant the issuer connector access on the staging replacement."
  }
}

# Invalid pins must fail input validation, even for paired services.
run "reject_production_image" {
  command = plan
  variables {
    release = { image = "us-central1-docker.pkg.dev/production/staging-admin-images/admin@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", version = "1" }
  }
  expect_failures = [var.release]
}

run "reject_panel_image_for_issuer" {
  command = plan
  variables {
    issuer_release = jsondecode(file("tests/paired-release.json")).panel
  }
  expect_failures = [var.issuer_release]
}

run "reject_production_issuer_image" {
  command = plan
  variables {
    issuer_release = { image = "us-central1-docker.pkg.dev/production/staging-admin-images/operator-identity@sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", version = "7" }
  }
  expect_failures = [var.issuer_release]
}

run "reject_mutable_issuer_image" {
  command = plan
  variables {
    issuer_release = { image = "us-central1-docker.pkg.dev/principle-staging-202611/staging-admin-images/operator-identity:latest", version = "7" }
  }
  expect_failures = [var.issuer_release]
}

run "reject_mutable_issuer_config" {
  command = plan
  variables {
    issuer_release = merge(jsondecode(file("tests/paired-release.json")).issuer, { version = "latest" })
  }
  expect_failures = [var.issuer_release]
}

run "reject_zero_issuer_config" {
  command = plan
  variables {
    issuer_release = merge(jsondecode(file("tests/paired-release.json")).issuer, { version = "0" })
  }
  expect_failures = [var.issuer_release]
}
