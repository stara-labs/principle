mock_provider "google" {
  override_resource {
    target = google_compute_backend_service.issuer
    values = { generated_id = 234567 }
  }
}

# Existing staging input, with both releases and issuer bootstrap unset.
run "default_omits_panel" {
  command = plan
  assert {
    condition     = length(google_cloud_run_v2_service.admin) == 0
    error_message = "The default plan must omit the panel service."
  }
}

run "default_omits_panel_config_access" {
  command = plan
  assert {
    condition     = length(google_secret_manager_secret_iam_member.config) == 0
    error_message = "The default plan must omit panel config access."
  }
}

run "default_omits_panel_reviewers" {
  command = plan
  assert {
    condition     = length(google_iap_web_backend_service_iam_member.reviewer) == 0
    error_message = "The default plan must omit panel reviewers."
  }
}

run "default_omits_panel_database_access" {
  command = plan
  assert {
    condition     = length(google_project_iam_member.sql) == 0
    error_message = "The default plan must omit the panel database grant."
  }
}

run "default_omits_issuer_identity" {
  command = plan
  assert {
    condition     = length(google_service_account.issuer) == 0
    error_message = "The default plan must omit the issuer identity."
  }
}

run "default_omits_issuer_secret" {
  command = plan
  assert {
    condition     = length(google_secret_manager_secret.issuer) == 0
    error_message = "The default plan must omit the issuer secret container."
  }
}

run "default_omits_issuer_backend" {
  command = plan
  assert {
    condition     = length(google_compute_backend_service.issuer) == 0
    error_message = "The default plan must omit the issuer backend."
  }
}

run "default_omits_issuer_service" {
  command = plan
  assert {
    condition     = length(google_cloud_run_v2_service.issuer) == 0
    error_message = "The default plan must omit the issuer service."
  }
}

run "default_omits_issuer_config_access" {
  command = plan
  assert {
    condition     = length(google_secret_manager_secret_iam_member.issuer) == 0
    error_message = "The default plan must omit issuer config access."
  }
}

run "default_omits_issuer_database_access" {
  command = plan
  assert {
    condition     = length(google_project_iam_member.issuer) == 0
    error_message = "The default plan must omit the issuer database grant."
  }
}

run "default_omits_issuer_reviewers" {
  command = plan
  assert {
    condition     = length(google_iap_web_backend_service_iam_member.issuer_reviewer) == 0
    error_message = "The default plan must omit issuer reviewers."
  }
}

run "default_omits_issuer_route" {
  command = plan
  assert {
    condition     = length(one(google_compute_url_map.edge.path_matcher).path_rule) == 0
    error_message = "The default plan must omit a sign-in route."
  }
}

run "default_has_no_issuer_audience" {
  command = plan
  assert {
    condition     = output.issuer_audience_backend_id == null
    error_message = "Do not fall back to the panel audience when the issuer is absent."
  }
}

# This separately approved step reserves an audience before config exists.
run "issuer_bootstrap_reserves_separate_identity" {
  command = plan
  variables {
    issuer_bootstrap = true
  }
  assert {
    condition     = one(google_service_account.issuer).account_id == "stage-admin-identity"
    error_message = "Reserve a distinct issuer identity."
  }
}

run "issuer_bootstrap_reserves_separate_secret" {
  command = plan
  variables {
    issuer_bootstrap = true
  }
  assert {
    condition     = one(google_secret_manager_secret.issuer).secret_id == "staging-admin-identity-config"
    error_message = "Reserve a distinct issuer secret container."
  }
}

run "issuer_bootstrap_requires_iap" {
  command = plan
  variables {
    issuer_bootstrap = true
  }
  assert {
    condition     = one(one(google_compute_backend_service.issuer).iap).enabled
    error_message = "Protect the issuer backend with IAP from creation."
  }
}

run "issuer_bootstrap_exposes_only_its_own_audience" {
  command = plan
  variables {
    issuer_bootstrap = true
  }
  assert {
    condition     = output.issuer_audience_backend_id == 234567
    error_message = "Use the issuer backend ID for the issuer audience."
  }
}

run "issuer_bootstrap_has_no_serving_target" {
  command = plan
  variables {
    issuer_bootstrap = true
  }
  assert {
    condition     = length(one(google_compute_backend_service.issuer).backend) == 0
    error_message = "Do not forward traffic to a service during issuer bootstrap."
  }
}

run "issuer_bootstrap_omits_service" {
  command = plan
  variables {
    issuer_bootstrap = true
  }
  assert {
    condition     = length(google_cloud_run_v2_service.issuer) == 0
    error_message = "Do not create an issuer service at bootstrap."
  }
}

run "issuer_bootstrap_omits_route" {
  command = plan
  variables {
    issuer_bootstrap = true
  }
  assert {
    condition     = length(one(google_compute_url_map.edge.path_matcher).path_rule) == 0
    error_message = "Do not publish a sign-in route before the paired release."
  }
}

run "issuer_bootstrap_omits_config_access" {
  command = plan
  variables {
    issuer_bootstrap = true
  }
  assert {
    condition     = length(google_secret_manager_secret_iam_member.issuer) == 0
    error_message = "Do not grant issuer config access at bootstrap."
  }
}

run "issuer_bootstrap_omits_database_access" {
  command = plan
  variables {
    issuer_bootstrap = true
  }
  assert {
    condition     = length(google_project_iam_member.issuer) == 0
    error_message = "Do not grant issuer database access at bootstrap."
  }
}

run "issuer_bootstrap_omits_invoker" {
  command = plan
  variables {
    issuer_bootstrap = true
  }
  assert {
    condition     = length(google_cloud_run_v2_service_iam_member.issuer_invoker) == 0
    error_message = "Do not grant issuer invocation at bootstrap."
  }
}

run "issuer_bootstrap_omits_reviewers" {
  command = plan
  variables {
    issuer_bootstrap = true
  }
  assert {
    condition     = length(google_iap_web_backend_service_iam_member.issuer_reviewer) == 0
    error_message = "Do not grant issuer IAP access at bootstrap."
  }
}
