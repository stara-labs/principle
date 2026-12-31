mock_provider "google" {
  mock_resource "google_service_account" {
    defaults = { name = "projects/principle-staging-202611/serviceAccounts/test@example.test" }
  }
  override_resource {
    target = google_service_account.accounts
    values = { email = "accounts@example.test" }
  }
  override_resource {
    target = google_compute_backend_service.accounts
    values = { id = "projects/principle-staging-202611/global/backendServices/principle-staging-admin-accounts" }
  }
  override_resource {
    target = google_compute_backend_service.issuer
    values = { id = "projects/principle-staging-202611/global/backendServices/principle-staging-admin-identity" }
  }
}

variables {
  release                       = jsondecode(file("tests/paired-release.json")).panel
  issuer_release                = jsondecode(file("tests/paired-release.json")).issuer
  issuer_bootstrap              = true
  operator_notification_channel = "projects/principle-staging-202611/notificationChannels/1234"
  operators                     = ["user:example@stara.co"]
  accounts_bootstrap            = true
  accounts_release              = jsondecode(file("tests/paired-release.json")).accounts
}

run "empty_backend_requires_iap" {
  command = plan
  variables { accounts_release = null }
  assert {
    condition     = one(google_compute_backend_service.accounts).iap[0].enabled
    error_message = "Require the protected backend even before the first service revision."
  }
}
run "preparation_cannot_read_credentials" {
  command = plan
  variables { accounts_release = null }
  assert {
    condition     = length(google_secret_manager_secret_iam_member.accounts) == 0
    error_message = "Reserve only the empty secret during preparation."
  }
}
run "preparation_cannot_connect_to_sql" {
  command = plan
  variables { accounts_release = null }
  assert {
    condition     = length(google_project_iam_member.accounts) == 0
    error_message = "No database connector grant before release."
  }
}
run "release_requires_bootstrap" {
  command = plan
  variables { accounts_bootstrap = false }
  expect_failures = [google_compute_url_map.edge]
}
run "reject_panel_image" {
  command = plan
  variables { accounts_release = jsondecode(file("tests/paired-release.json")).panel }
  expect_failures = [var.accounts_release]
}
run "reject_secret_alias" {
  command = plan
  variables { accounts_release = merge(jsondecode(file("tests/paired-release.json")).accounts, { version = "latest" }) }
  expect_failures = [var.accounts_release]
}
run "require_monitored_release" {
  command = plan
  variables {
    operator_notification_channel = null
    operators                     = []
  }
  expect_failures = [google_compute_url_map.edge]
}
run "named_panel_access_does_not_admit_to_accounts" {
  command = plan
  assert {
    condition     = length(google_iap_web_backend_service_iam_member.accounts_reviewer) == 0
    error_message = "Keep accounts closed when the panel already has a reviewer."
  }
}
run "account_service_isolated" {
  command = plan
  assert {
    condition     = one(google_cloud_run_v2_service.accounts).template[0].service_account == "accounts@example.test"
    error_message = "Only the dedicated account service identity may run this workload."
  }
}
run "no_default_url" {
  command = plan
  assert {
    condition     = one(google_cloud_run_v2_service.accounts).default_uri_disabled
    error_message = "Disable direct service URLs."
  }
}
run "only_iap_agent_invokes" {
  command = plan
  assert {
    condition     = one(google_cloud_run_v2_service_iam_member.accounts_invoker).member == "serviceAccount:service-819610010044@gcp-sa-iap.iam.gserviceaccount.com"
    error_message = "Require the staging IAP agent."
  }
}
run "pinned_private_mount" {
  command = plan
  assert {
    condition     = one(google_cloud_run_v2_service.accounts).template[0].volumes[0].secret[0].items[0].version == "9"
    error_message = "Use the account configuration pin, independent of panel and issuer pins."
  }
}
run "forward_client_ip_from_proxy" {
  command = plan
  assert {
    condition     = toset(one(google_compute_backend_service.accounts).custom_request_headers) == toset(["X-Principle-Client-IP:{client_ip_address}"])
    error_message = "Configure the trusted load balancer value for password resets."
  }
}
run "account_paths_and_assets_only" {
  command = plan
  assert {
    condition = toset(one([for rule in one(google_compute_url_map.edge.path_matcher).path_rule : rule.paths
    if rule.service == one(google_compute_backend_service.accounts).id])) == toset(["/internal/operators", "/internal/operators/*"])
    error_message = "Keep sign-in and panel requests on their existing backends."
  }
}
run "account_controls_monitored" {
  command = plan
  assert {
    condition     = strcontains(one(google_monitoring_alert_policy.operator_control).conditions[0].condition_matched_log[0].filter, local.accounts_failed)
    error_message = "Watch bounded startup, database and control failures."
  }
}
run "directory_requires_accounts" {
  command = plan
  variables {
    accounts_release   = null
    operator_directory = true
  }
  expect_failures = [google_compute_url_map.edge]
}
run "admission_requires_directory" {
  command = plan
  variables { accounts_operators = ["user:example@stara.co"] }
  expect_failures = [google_compute_url_map.edge]
}
run "deny_unapproved_account_operator" {
  command = plan
  variables {
    operator_directory = true
    accounts_operators = ["user:other@stara.co"]
  }
  expect_failures = [google_compute_url_map.edge]
}
run "both_services_resolve_the_directory" {
  command = plan
  variables { operator_directory = true }
  assert {
    condition = alltrue([for service in [one(google_cloud_run_v2_service.issuer), one(google_cloud_run_v2_service.admin)] :
    one([for entry in service.template[0].containers[0].env : entry.value if entry.name == "OPERATOR_DIRECTORY"]) == "enabled"])
    error_message = "Switch issuer and panel to the same directory."
  }
}
run "approved_account_operator_only" {
  command = plan
  variables {
    operator_directory = true
    accounts_operators = ["user:example@stara.co"]
  }
  assert {
    condition     = one(google_iap_web_backend_service_iam_member.accounts_reviewer).member == "user:example@stara.co"
    error_message = "Bind the explicitly approved work identity."
  }
}
