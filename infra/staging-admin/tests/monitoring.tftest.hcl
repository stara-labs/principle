mock_provider "google" {}

# A qualified destination must be configurable before either IAP allowlist opens.
variables {
  release                       = jsondecode(file("tests/paired-release.json")).panel
  issuer_bootstrap              = true
  issuer_release                = jsondecode(file("tests/paired-release.json")).issuer
  operator_notification_channel = "projects/principle-staging-202611/notificationChannels/1234"
}

run "no_channel_omits_the_bucket" {
  command = plan
  variables { operator_notification_channel = null }
  assert {
    condition     = length(google_logging_project_bucket_config.operator) == 0
    error_message = "Keep the diagnostic bucket absent until monitoring is approved."
  }
}

run "no_channel_omits_the_sink" {
  command = plan
  variables { operator_notification_channel = null }
  assert {
    condition     = length(google_logging_project_sink.operator) == 0
    error_message = "Leave telemetry routing off unless requested."
  }
}

run "no_channel_omits_the_metric" {
  command = plan
  variables { operator_notification_channel = null }
  assert {
    condition     = length(google_logging_metric.operator_denials) == 0
    error_message = "Leave denial metrics off on an unqualified deployment."
  }
}

run "no_channel_omits_both_alerts" {
  command = plan
  variables { operator_notification_channel = null }
  assert {
    condition     = length(concat(google_monitoring_alert_policy.operator_spike, google_monitoring_alert_policy.operator_control)) == 0
    error_message = "Do not enable either policy without a channel."
  }
}

run "reject_foreign_channel" {
  command = plan
  variables { operator_notification_channel = "projects/other/notificationChannels/1234" }
  expect_failures = [var.operator_notification_channel]
}

run "reject_address_instead_of_channel" {
  command = plan
  variables { operator_notification_channel = "operator@example.test" }
  expect_failures = [var.operator_notification_channel]
}

run "reject_named_admission_without_monitoring" {
  command = plan
  variables {
    operator_notification_channel = null
    operators                     = ["user:reviewer@stara.co"]
  }
  expect_failures = [google_compute_url_map.edge]
}

run "reject_monitoring_without_issuer" {
  command = plan
  variables { issuer_release = null }
  expect_failures = [google_compute_url_map.edge]
}

run "monitoring_alone_grants_no_access" {
  command = plan
  assert {
    condition     = length(google_iap_web_backend_service_iam_member.reviewer) + length(google_iap_web_backend_service_iam_member.issuer_reviewer) == 0
    error_message = "Allow monitoring qualification before either backend admits operators."
  }
}

run "diagnostics_have_the_supplementary_lifetime" {
  command = plan
  assert {
    condition     = one(google_logging_project_bucket_config.operator).retention_days == 90
    error_message = "Keep the dedicated diagnostic copy for 90 days."
  }
}

run "diagnostics_never_leave_the_staging_project" {
  command = plan
  assert {
    condition     = one(google_logging_project_sink.operator).destination == "logging.googleapis.com/projects/principle-staging-202611/locations/us-central1/buckets/staging-operator-failures"
    error_message = "Route the exact event subset to the dedicated staging bucket only."
  }
}

run "sink_follows_both_approved_event_filters" {
  command = plan
  assert {
    condition     = one(google_logging_project_sink.operator).filter == "${local.operator_stderr}AND (${local.denial_events} OR ${local.control_events})"
    error_message = "Restrict the sink to the same two event groups as the policies."
  }
}

run "match_only_staging_container_stderr" {
  command = plan
  assert {
    condition     = local.operator_stderr == <<-FILTER
      resource.type="cloud_run_revision"
      AND resource.labels.project_id="principle-staging-202611"
      AND resource.labels.location="us-central1"
      AND log_id("run.googleapis.com/stderr")
    FILTER
    error_message = "Exclude request logs, other inputs and the wrong deployment."
  }
}

run "denial_metric_has_exact_service_message_pairs" {
  command = plan
  assert {
    condition     = one(google_logging_metric.operator_denials).filter == <<-FILTER
      ${trimspace(local.operator_stderr)}
      AND (
        (resource.labels.service_name="principle-staging-admin" AND textPayload =~ "^operator[.]access[.]denied$")
        OR (resource.labels.service_name="principle-staging-admin-identity" AND textPayload =~ "^operator[.]identity[.]access[.]denied$")
      )
    FILTER
    error_message = "Count only the fixed ordinary denial for the service emitting it."
  }
}

run "spike_uses_the_denial_counter" {
  command = plan
  assert {
    condition = google_monitoring_alert_policy.operator_spike[0].conditions[0].condition_threshold[0].filter == join(" AND ", [
      "resource.type=\"cloud_run_revision\"",
      "resource.labels.project_id=\"principle-staging-202611\"",
      "metric.type=\"logging.googleapis.com/user/staging_operator_access_denied\""
    ])
    error_message = "Count staging denials across revisions of the two protected services."
  }
}

run "spike_threshold_excludes_isolated_denials" {
  command = plan
  assert {
    condition = [for rule in google_monitoring_alert_policy.operator_spike[0].conditions[0].condition_threshold :
      [rule.comparison, rule.threshold_value, rule.duration]
    ] == [["COMPARISON_GT", 4, "0s"]]
    error_message = "The first four failures stay below the alert boundary. The fifth crosses it."
  }
}

run "spike_sums_both_services_across_five_minutes" {
  command = plan
  assert {
    condition = [for aggregation in google_monitoring_alert_policy.operator_spike[0].conditions[0].condition_threshold[0].aggregations :
      [aggregation.alignment_period, aggregation.per_series_aligner, aggregation.cross_series_reducer]
    ] == [["300s", "ALIGN_SUM", "REDUCE_SUM"]]
    error_message = "Do not fragment spikes by service, instance or revision."
  }
}

run "critical_event_is_an_immediate_log_match" {
  command = plan
  assert {
    condition     = google_monitoring_alert_policy.operator_control[0].conditions[0].condition_matched_log[0].filter == "${local.operator_stderr}AND ${local.control_events}"
    error_message = "A control failure must not wait for a spike."
  }
}

run "notify_once_per_five_minutes_on_repeated_control_failure" {
  command = plan
  assert {
    condition     = google_monitoring_alert_policy.operator_control[0].alert_strategy[0].notification_rate_limit[0].period == "300s"
    error_message = "Rate-limit follow-up notifications on the first-event alert."
  }
}

run "control_filters_reject_suffixes_and_isolated_denials" {
  command = plan
  assert {
    condition = alltrue([for pair in regexall("service_name=\"([^\"]+)\" AND textPayload =~ \"([^\"]+)\"", local.control_events) :
      !can(regex(pair[1], "operator.access.denied")) &&
      !can(regex(pair[1], "operator.identity.access.denied")) &&
      !can(regex(pair[1], "operator.control.failed private detail")) &&
      !can(regex(pair[1], "operator.identity.control.failed private detail"))
    ])
    error_message = "The critical path must reject ordinary denials and detailed diagnostics."
  }
}

run "control_filters_accept_the_right_service_signals" {
  command = plan
  assert {
    condition = [for pair in regexall("service_name=\"([^\"]+)\" AND textPayload =~ \"([^\"]+)\"", local.control_events) :
      [pair[0], can(regex(pair[1], "operator.control.failed")), can(regex(pair[1], "operator.identity.control.failed"))]
    ] == [["principle-staging-admin", true, false], ["principle-staging-admin-identity", false, true]]
    error_message = "Match exactly one control failure string per service."
  }
}

run "denial_metric_does_not_extract_labels" {
  command = plan
  assert {
    condition     = one(google_logging_metric.operator_denials).label_extractors == null
    error_message = "Never derive metric dimensions from request or log content."
  }
}

run "spike_has_no_extra_grouping" {
  command = plan
  assert {
    condition     = google_monitoring_alert_policy.operator_spike[0].conditions[0].condition_threshold[0].aggregations[0].group_by_fields == null
    error_message = "Do not partition the aggregate by service, revision or any other resource dimension."
  }
}

run "critical_alert_does_not_extract_labels" {
  command = plan
  assert {
    condition     = google_monitoring_alert_policy.operator_control[0].conditions[0].condition_matched_log[0].label_extractors == null
    error_message = "Keep private fields out of critical alert labels."
  }
}

run "both_policies_use_one_approved_channel" {
  command = plan
  assert {
    condition = [for policy in concat(google_monitoring_alert_policy.operator_spike, google_monitoring_alert_policy.operator_control) :
      [policy.enabled, one(policy.notification_channels)]
    ] == [[true, var.operator_notification_channel], [true, var.operator_notification_channel]]
    error_message = "Send both active policies to the same single approved staging channel."
  }
}
