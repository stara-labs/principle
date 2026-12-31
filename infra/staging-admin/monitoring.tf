# Only the existing channel's resource name belongs here. Approval, ownership,
# delivery and acknowledgement must be verified separately before admission.
variable "operator_notification_channel" {
  description = "Pre-approved staging Cloud Monitoring notification channel. Null leaves monitoring off."
  type        = string
  default     = null

  validation {
    condition = var.operator_notification_channel == null || can(regex(
      "^projects/principle-staging-202611/notificationChannels/[1-9][0-9]*$", var.operator_notification_channel
    ))
    error_message = "Supply one staging channel resource name. Never put an address or webhook in this input."
  }
}

locals {
  monitoring_count = var.operator_notification_channel == null ? 0 : 1

  # Match the exact container log and service. Never collect request logs or
  # extract labels from input, identities, errors or URLs.
  operator_stderr = <<-FILTER
    resource.type="cloud_run_revision"
    AND resource.labels.project_id="${local.project}"
    AND resource.labels.location="us-central1"
    AND log_id("run.googleapis.com/stderr")
  FILTER
  # Include only bounded account-service signals when that backend exists.
  accounts_denied = "(resource.labels.service_name=\"${local.accounts_name}\" AND textPayload =~ \"^operator[.]accounts[.]denied$\")"
  accounts_failed = "(resource.labels.service_name=\"${local.accounts_name}\" AND textPayload =~ \"^operator[.]accounts[.](control[.]failed|(database|startup)[.]unavailable)$\")"
  denial_events   = <<-FILTER
    (
      (resource.labels.service_name="${local.name}" AND textPayload =~ "^operator[.]access[.]denied$")
      OR (resource.labels.service_name="${local.issuer_name}" AND textPayload =~ "^operator[.]identity[.]access[.]denied$")${local.accounts_enabled ? " OR ${local.accounts_denied}" : ""}
    )
  FILTER
  control_events  = <<-FILTER
    (
      (resource.labels.service_name="${local.name}" AND textPayload =~ "^operator[.](control[.]failed|(database|listener|startup)[.]unavailable)$")
      OR (resource.labels.service_name="${local.issuer_name}" AND textPayload =~ "^operator[.]identity[.](control[.]failed|(database|listener|startup)[.]unavailable)$")${local.accounts_enabled ? " OR ${local.accounts_failed}" : ""}
    )
  FILTER
}

resource "google_logging_project_bucket_config" "operator" {
  count          = local.monitoring_count
  project        = local.project
  location       = "us-central1"
  bucket_id      = "staging-operator-failures"
  retention_days = 90

  lifecycle {
    prevent_destroy = true
  }
}

# Logging routes to a bucket in the same project without a separate IAM grant.
resource "google_logging_project_sink" "operator" {
  count   = local.monitoring_count
  project = local.project
  name    = "staging-operator-failures"
  destination = join("/", [
    "logging.googleapis.com/projects", local.project,
    "locations", google_logging_project_bucket_config.operator[0].location,
    "buckets", google_logging_project_bucket_config.operator[0].bucket_id
  ])
  filter = "${local.operator_stderr}AND (${local.denial_events} OR ${local.control_events})"
}

resource "google_logging_metric" "operator_denials" {
  count   = local.monitoring_count
  project = local.project
  name    = "staging_operator_access_denied"
  filter  = "${local.operator_stderr}AND ${local.denial_events}"

  metric_descriptor {
    metric_kind = "DELTA"
    value_type  = "INT64"
    unit        = "1"
  }
}

resource "google_monitoring_alert_policy" "operator_spike" {
  count                 = local.monitoring_count
  project               = local.project
  display_name          = "Staging operator access denial spike"
  combiner              = "OR"
  enabled               = true
  severity              = "WARNING"
  notification_channels = [var.operator_notification_channel]

  conditions {
    display_name = local.accounts_enabled ? "Five or more denials across three services in five minutes" : "Five or more denials across both services in five minutes"
    condition_threshold {
      filter = join(" AND ", [
        "resource.type=\"cloud_run_revision\"",
        "resource.labels.project_id=\"${local.project}\"",
        "metric.type=\"logging.googleapis.com/user/${google_logging_metric.operator_denials[0].name}\""
      ])
      comparison      = "COMPARISON_GT"
      threshold_value = 4
      duration        = "0s"
      aggregations {
        alignment_period     = "300s"
        per_series_aligner   = "ALIGN_SUM"
        cross_series_reducer = "REDUCE_SUM"
      }
    }
  }

  depends_on = [google_logging_project_sink.operator]
}

resource "google_monitoring_alert_policy" "operator_control" {
  count                 = local.monitoring_count
  project               = local.project
  display_name          = "Staging operator control unavailable"
  combiner              = "OR"
  enabled               = true
  severity              = "CRITICAL"
  notification_channels = [var.operator_notification_channel]

  conditions {
    display_name = "A session or panel control could not be confirmed"
    condition_matched_log {
      filter = "${local.operator_stderr}AND ${local.control_events}"
    }
  }
  alert_strategy {
    # Notify on the first event. Limit repeated notifications for the same condition.
    notification_rate_limit { period = "300s" }
  }

  depends_on = [google_logging_project_sink.operator]
}
