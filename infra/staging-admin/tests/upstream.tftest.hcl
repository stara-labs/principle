mock_provider "google" {}

variables {
  release                       = jsondecode(file("tests/paired-release.json")).panel
  issuer_bootstrap              = true
  issuer_release                = jsondecode(file("tests/paired-release.json")).issuer
  operator_notification_channel = "projects/principle-staging-202611/notificationChannels/1234"
  operator_google_monitoring = {
    tenant_id       = "operator-fixture"
    browser_key_uid = "11111111-2222-4333-8444-555555555555"
  }
}

run "existing_monitoring_adds_no_google_alerts_by_default" {
  command = plan
  variables { operator_google_monitoring = null }
  assert {
    condition     = length(google_monitoring_alert_policy.operator_google) == 0
    error_message = "The existing service channel alone must not enable upstream alerts."
  }
}

run "reject_google_alerts_without_channel" {
  command = plan
  variables { operator_notification_channel = null }
  expect_failures = [google_monitoring_alert_policy.operator_google]
}

run "reject_unscoped_tenant" {
  command = plan
  variables {
    operator_google_monitoring = {
      tenant_id       = "*"
      browser_key_uid = "11111111-2222-4333-8444-555555555555"
    }
  }
  expect_failures = [var.operator_google_monitoring]
}

run "reject_non_uid_input" {
  command = plan
  variables {
    operator_google_monitoring = {
      tenant_id       = "operator-fixture"
      browser_key_uid = "invalid-credential-identifier"
    }
  }
  expect_failures = [var.operator_google_monitoring]
}

run "only_the_four_reviewed_google_warnings" {
  command = plan
  assert {
    condition = toset(keys(google_monitoring_alert_policy.operator_google)) == toset([
      "edge", "password", "enrollment", "challenge",
    ])
    error_message = "Plan exactly the four reviewed upstream warnings."
  }
}

run "edge_counts_both_admin_targets_only_before_backend_selection" {
  command = plan
  assert {
    condition = google_monitoring_alert_policy.operator_google["edge"].conditions[0].condition_threshold[0].filter == join(" AND ", [
      "resource.labels.project_id=\"principle-staging-202611\"",
      "metric.type=\"loadbalancing.googleapis.com/https/request_count\"",
      "resource.type=\"https_lb_rule\"",
      "resource.labels.forwarding_rule_name=\"principle-staging-admin\"",
      "resource.labels.url_map_name=\"principle-staging-admin\"",
      "resource.labels.target_proxy_name=\"principle-staging-admin\"",
      "resource.labels.backend_target_name=one_of(\"principle-staging-admin\",\"principle-staging-admin-identity\")",
      "resource.labels.backend_name=\"NO_BACKEND_SELECTED\"",
      "(metric.labels.response_code=401 OR metric.labels.response_code=403)",
    ])
    error_message = "Keep both status codes scoped to the dedicated admin frontend and its two targets."
  }
}

run "password_counts_only_the_dedicated_browser_method_and_key" {
  command = plan
  assert {
    condition = google_monitoring_alert_policy.operator_google["password"].conditions[0].condition_threshold[0].filter == join(" AND ", [
      "resource.labels.project_id=\"principle-staging-202611\"",
      "metric.type=\"serviceruntime.googleapis.com/api/request_count\"",
      "resource.type=\"consumed_api\"",
      "resource.labels.service=\"identitytoolkit.googleapis.com\"",
      "resource.labels.method=\"google.cloud.identitytoolkit.v1.AuthenticationService.SignInWithPassword\"",
      "resource.labels.credential_id=\"apikey:11111111-2222-4333-8444-555555555555\"",
      "metric.labels.response_code_class=\"4xx\"",
    ])
    error_message = "Keep unrelated credentials, account lookups and successful requests out of the password count."
  }
}

run "totp_counts_only_the_operator_tenant_for_both_steps" {
  command = plan
  assert {
    condition = alltrue([for step, counter in {
      enrollment = "enrollment_attempt_count"
      challenge  = "sign_in_challenge_attempt_count"
      } : google_monitoring_alert_policy.operator_google[step].conditions[0].condition_threshold[0].filter == join(" AND ", [
        "resource.labels.project_id=\"principle-staging-202611\"",
        "resource.type=\"identitytoolkit_tenant\"",
        "resource.labels.tenant_name=one_of(\"operator-fixture\",\"projects/principle-staging-202611/tenants/operator-fixture\",\"projects/819610010044/tenants/operator-fixture\")",
        "metric.labels.response_code>=400",
        "metric.labels.response_code<500",
        "metric.type=\"identitytoolkit.googleapis.com/mfa/totp/${counter}\"",
    ])])
    error_message = "Enrollment and sign-in need separate client error counters pinned to the same operator tenant."
  }
}

run "warn_on_fifth_response_within_each_signal" {
  command = plan
  assert {
    condition = alltrue([for policy in google_monitoring_alert_policy.operator_google :
      one(policy.conditions).condition_threshold[0].comparison == "COMPARISON_GT" &&
      one(policy.conditions).condition_threshold[0].threshold_value == 4 &&
      one(policy.conditions).condition_threshold[0].duration == "0s"
    ])
    error_message = "Warn independently on the fifth response without another sustained interval."
  }
}

run "aggregate_each_five_minute_sum_without_extra_dimensions" {
  command = plan
  assert {
    condition = alltrue([for policy in google_monitoring_alert_policy.operator_google :
      one(policy.conditions).condition_threshold[0].aggregations[0].alignment_period == "300s" &&
      one(policy.conditions).condition_threshold[0].aggregations[0].per_series_aligner == "ALIGN_SUM" &&
      one(policy.conditions).condition_threshold[0].aggregations[0].cross_series_reducer == "REDUCE_SUM" &&
      one(policy.conditions).condition_threshold[0].aggregations[0].group_by_fields == null
    ])
    error_message = "Count all matching responses in the window without preserving label groups."
  }
}

run "frontend_warning_expires_after_the_minimum_missing_data_timeout" {
  command = plan
  assert {
    condition     = try(one(google_monitoring_alert_policy.operator_google["edge"].alert_strategy).auto_close, null) == "1800s"
    error_message = "The frontend warning must use a 30-minute missing-data timeout."
  }
}

run "provider_warnings_keep_their_existing_closure_behavior" {
  command = plan
  assert {
    condition = alltrue([
      for signal, policy in google_monitoring_alert_policy.operator_google :
      length(policy.alert_strategy) == 0 if signal != "edge"
    ])
    error_message = "Do not change password or authenticator alert strategies."
  }
}

run "route_active_warnings_only_to_the_approved_channel" {
  command = plan
  assert {
    condition = alltrue([for policy in google_monitoring_alert_policy.operator_google :
      policy.enabled && policy.severity == "WARNING" && one(policy.notification_channels) == var.operator_notification_channel
    ])
    error_message = "Every upstream warning must use exactly the approved staging channel."
  }
}

run "google_monitoring_grants_no_admission" {
  command = plan
  assert {
    condition = length(concat(
      google_iap_web_backend_service_iam_member.reviewer,
      google_iap_web_backend_service_iam_member.issuer_reviewer,
    )) == 0
    error_message = "Neither IAP backend should admit a user during monitoring setup."
  }
}

run "preserve_observed_panel_template" {
  command = plan
  variables {
    release = merge(jsondecode(file("tests/paired-release.json")).panel, {
      observed_template = {
        revision       = "principle-staging-admin-restore-1234abcd"
        gcloud_version = "500.1.2"
      }
    })
  }
  assert {
    condition     = google_cloud_run_v2_service.admin[0].template[0].revision == "principle-staging-admin-restore-1234abcd"
    error_message = "Keep the observed no-traffic template name during an alert-only plan."
  }
}

run "preserve_observed_gcloud_client" {
  command = plan
  variables {
    release = merge(jsondecode(file("tests/paired-release.json")).panel, {
      observed_template = {
        revision       = "principle-staging-admin-r12345-2"
        gcloud_version = "500.1.2"
      }
    })
  }
  assert {
    condition     = [google_cloud_run_v2_service.admin[0].client, google_cloud_run_v2_service.admin[0].client_version] == ["gcloud", "500.1.2"]
    error_message = "Pin the gcloud client and version as a pair."
  }
}

run "reject_a_different_service_as_panel_template" {
  command = plan
  variables {
    release = merge(jsondecode(file("tests/paired-release.json")).panel, {
      observed_template = {
        revision       = "principle-staging-admin-identity-r12345-2"
        gcloud_version = "500.1.2"
      }
    })
  }
  expect_failures = [var.release]
}

run "reject_unknown_observed_client_version" {
  command = plan
  variables {
    release = merge(jsondecode(file("tests/paired-release.json")).panel, {
      observed_template = {
        revision       = "principle-staging-admin-r12345-2"
        gcloud_version = "latest"
      }
    })
  }
  expect_failures = [var.release]
}
