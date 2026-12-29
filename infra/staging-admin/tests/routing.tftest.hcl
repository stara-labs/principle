mock_provider "google" {
  mock_resource "google_service_account" {
    defaults = { name = "projects/principle-staging-202611/serviceAccounts/test@example.test" }
  }

  override_resource {
    target = google_compute_backend_service.edge
    values = { id = "projects/principle-staging-202611/global/backendServices/principle-staging-admin" }
  }

  override_resource {
    target = google_compute_backend_service.issuer
    values = { id = "projects/principle-staging-202611/global/backendServices/principle-staging-admin-identity" }
  }
}

variables {
  operator_notification_channel = "projects/principle-staging-202611/notificationChannels/1234"
  release                       = jsondecode(file("tests/paired-release.json")).panel
  issuer_bootstrap              = true
  issuer_release                = jsondecode(file("tests/paired-release.json")).issuer
  operators                     = ["user:example@stara.co"]
}

# Follow sign-in from the one allowed hostname to the issuer service.
run "panel_requires_iap" {
  command = plan
  assert {
    condition     = google_compute_backend_service.edge.iap[0].enabled
    error_message = "Enable IAP on the panel backend."
  }
}

run "panel_invoker_is_iap_agent" {
  command = plan
  assert {
    condition     = google_cloud_run_v2_service_iam_member.iap_invoker[0].member == "serviceAccount:service-819610010044@gcp-sa-iap.iam.gserviceaccount.com"
    error_message = "Bind only the designated IAP invoker to the panel."
  }
}

run "panel_grants_the_one_requested_reviewer" {
  command = plan
  assert {
    condition     = length(google_iap_web_backend_service_iam_member.reviewer) == 1
    error_message = "Grant only the single requested panel reviewer."
  }
}

run "only_the_staging_admin_host_is_matched" {
  command = plan
  assert {
    condition     = toset(one(google_compute_url_map.edge.host_rule).hosts) == toset(["admin.staging.principle.tax"])
    error_message = "Keep both services on the dedicated staging admin hostname."
  }
}

run "panel_is_default_backend" {
  command = plan
  assert {
    condition     = one(google_compute_url_map.edge.path_matcher).default_service == google_compute_backend_service.edge.id
    error_message = "All other requests must stay on the protected panel."
  }
}

run "only_sign_in_and_descendants_have_a_route" {
  command = plan
  assert {
    condition     = toset(one(one(google_compute_url_map.edge.path_matcher).path_rule).paths) == toset(["/internal/sign-in", "/internal/sign-in/*"])
    error_message = "Route just sign-in and its descendants. Do not widen the prefix."
  }
}

run "sign_in_targets_issuer_backend" {
  command = plan
  assert {
    condition     = one(one(google_compute_url_map.edge.path_matcher).path_rule).service == one(google_compute_backend_service.issuer).id
    error_message = "Send the sign-in rule to the issuer backend."
  }
}

run "issuer_backend_requires_iap" {
  command = plan
  assert {
    condition     = one(one(google_compute_backend_service.issuer).iap).enabled
    error_message = "Protect the active issuer backend with IAP."
  }
}

run "issuer_backend_uses_only_issuer_endpoint" {
  command = plan
  assert {
    condition     = one(one(google_compute_backend_service.issuer).backend).group == one(google_compute_region_network_endpoint_group.issuer).id
    error_message = "Limit the sign-in backend to the issuer endpoint group."
  }
}

run "issuer_endpoint_targets_issuer_service" {
  command = plan
  assert {
    condition     = one(one(google_compute_region_network_endpoint_group.issuer).cloud_run).service == "principle-staging-admin-identity"
    error_message = "Keep the sign-in endpoint on its own service."
  }
}

run "issuer_invocation_is_limited_to_iap" {
  command = plan
  assert {
    condition = [for grant in google_cloud_run_v2_service_iam_member.issuer_invoker : {
      service = grant.name, member = grant.member, role = grant.role
      }] == [{
      service = "principle-staging-admin-identity"
      member  = "serviceAccount:service-819610010044@gcp-sa-iap.iam.gserviceaccount.com"
      role    = "roles/run.invoker"
    }]
    error_message = "Allow only the designated IAP invoker on the issuer service."
  }
}

# Both protected backends must admit the same named users or neither.
run "panel_grants_only_named_operators" {
  command = plan
  variables {
    operators = ["user:example@stara.co", "user:reviewer@stara.co"]
  }
  assert {
    condition = [for grant in google_iap_web_backend_service_iam_member.reviewer : {
      backend = grant.web_backend_service, member = grant.member, role = grant.role
      }] == [for operator in var.operators : {
      backend = "principle-staging-admin"
      member  = operator
      role    = "roles/iap.httpsResourceAccessor"
    }]
    error_message = "Grant panel access only to the approved individual operators."
  }
}

run "panel_grants_nobody_before_admission" {
  command = plan
  variables {
    operators = []
  }
  assert {
    condition     = length(google_iap_web_backend_service_iam_member.reviewer) == 0
    error_message = "Paired deployment alone must not grant panel access."
  }
}

run "issuer_grants_only_named_operators" {
  command = plan
  variables {
    operators = ["user:example@stara.co", "user:reviewer@stara.co"]
  }
  assert {
    condition = [for grant in google_iap_web_backend_service_iam_member.issuer_reviewer : {
      backend = grant.web_backend_service, member = grant.member, role = grant.role
      }] == [for operator in var.operators : {
      backend = "principle-staging-admin-identity"
      member  = operator
      role    = "roles/iap.httpsResourceAccessor"
    }]
    error_message = "Grant issuer access only to the approved individual operators."
  }
}

run "issuer_grants_nobody_before_admission" {
  command = plan
  variables {
    operators = []
  }
  assert {
    condition     = length(google_iap_web_backend_service_iam_member.issuer_reviewer) == 0
    error_message = "Paired deployment alone must not grant issuer access."
  }
}

run "prepared_issuer_does_not_receive_panel_traffic" {
  command = plan
  variables {
    operator_notification_channel = null
    issuer_release                = null
    operators                     = []
  }
  assert {
    condition     = length(one(google_compute_url_map.edge.path_matcher).path_rule) == 0
    error_message = "Preparing an issuer audience must not divert any requests from the panel."
  }
}

run "panel_only_has_no_sign_in_rule" {
  command = plan
  variables {
    operator_notification_channel = null
    issuer_bootstrap              = false
    issuer_release                = null
    operators                     = []
  }
  assert {
    condition     = length(one(google_compute_url_map.edge.path_matcher).path_rule) == 0
    error_message = "Without the issuer release do not expose a sign-in route."
  }
}

run "issuer_preparation_with_panel_keeps_issuer_secret_private" {
  command = plan
  variables {
    operator_notification_channel = null
    issuer_release                = null
    operators                     = []
  }
  assert {
    condition     = length(google_secret_manager_secret_iam_member.issuer) == 0
    error_message = "The panel alone must not activate issuer configuration access."
  }
}

# Keep the other inputs valid so the failing guard is unambiguous.
run "reject_public_access" {
  command = plan
  variables {
    operators = ["allUsers"]
  }
  expect_failures = [var.operators]
}

run "reject_group_access" {
  command = plan
  variables {
    operators = ["group:example@stara.co"]
  }
  expect_failures = [var.operators]
}

run "reject_operator_outside_the_approved_domain" {
  command = plan
  variables {
    operators = ["user:example@example.test"]
  }
  expect_failures = [var.operators]
}

run "reject_more_than_two_operators" {
  command = plan
  variables {
    operators = ["user:first@stara.co", "user:second@stara.co", "user:third@stara.co"]
  }
  expect_failures = [var.operators]
}

run "reject_duplicate_operators" {
  command = plan
  variables {
    operators = ["user:example@stara.co", "user:example@stara.co"]
  }
  expect_failures = [var.operators]
}

run "reject_issuer_without_bootstrap" {
  command = plan
  variables {
    operator_notification_channel = null
    issuer_bootstrap              = false
    operators                     = []
  }
  expect_failures = [google_compute_url_map.edge]
}

run "reject_issuer_without_panel" {
  command = plan
  variables {
    operator_notification_channel = null
    release                       = null
    operators                     = []
  }
  expect_failures = [google_compute_url_map.edge]
}

run "reject_panel_admission_without_issuer" {
  command = plan
  variables {
    issuer_release = null
  }
  expect_failures = [google_compute_url_map.edge]
}

run "reject_bootstrap_admission" {
  command = plan
  variables {
    release        = null
    issuer_release = null
  }
  expect_failures = [google_compute_url_map.edge]
}
