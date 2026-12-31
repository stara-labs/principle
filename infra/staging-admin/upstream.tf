# These inputs identify metric series. Never supply a browser key value.
variable "operator_google_monitoring" {
  description = "Staging operator tenant ID and the UUID of its dedicated browser key. Null leaves upstream alerts off."
  type = object({
    tenant_id       = string
    browser_key_uid = string
  })
  default = null

  validation {
    condition = var.operator_google_monitoring == null || can(regex(
      "^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$", var.operator_google_monitoring.tenant_id
    ))
    error_message = "Supply only the short staging operator tenant ID."
  }
  validation {
    condition = var.operator_google_monitoring == null || can(regex(
      "^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$", var.operator_google_monitoring.browser_key_uid
    ))
    error_message = "Supply the browser key UID in UUID form. Keep key values out of the plan."
  }
}

locals {
  frontend_targets = concat(
    [local.name, local.issuer_name],
    local.accounts_enabled ? [local.accounts_name] : []
  )
  # Check which spelling Google emits for this tenant during qualification.
  operator_tenant_names = var.operator_google_monitoring == null ? [] : [
    var.operator_google_monitoring.tenant_id,
    "projects/${local.project}/tenants/${var.operator_google_monitoring.tenant_id}",
    "projects/819610010044/tenants/${var.operator_google_monitoring.tenant_id}",
  ]
  totp_failures = [
    "resource.type=\"identitytoolkit_tenant\"",
    "resource.labels.tenant_name=one_of(${join(",", formatlist("%q", local.operator_tenant_names))})",
    "metric.labels.response_code>=400",
    "metric.labels.response_code<500",
  ]

  google_failure_signals = var.operator_google_monitoring == null ? {} : {
    # IAP can respond before a backend handles the request. A frontend
    # rejection alone cannot establish which control denied access.
    edge = {
      label = "frontend 401 or 403 before backend selection"
      filters = [
        "metric.type=\"loadbalancing.googleapis.com/https/request_count\"",
        "resource.type=\"https_lb_rule\"",
        "resource.labels.forwarding_rule_name=\"${local.name}\"",
        "resource.labels.url_map_name=\"${local.name}\"",
        "resource.labels.target_proxy_name=\"${local.name}\"",
        "resource.labels.backend_target_name=one_of(${join(",", formatlist("%q", local.frontend_targets))})",
        "resource.labels.backend_name=\"NO_BACKEND_SELECTED\"",
        "(metric.labels.response_code=401 OR metric.labels.response_code=403)",
      ]
    }
    # Service Runtime exposes the calling credential and method. There is
    # no tenant or individual password verdict on this metric.
    password = {
      label = "browser password sign-in 4xx"
      filters = [
        "metric.type=\"serviceruntime.googleapis.com/api/request_count\"",
        "resource.type=\"consumed_api\"",
        "resource.labels.service=\"identitytoolkit.googleapis.com\"",
        "resource.labels.method=\"google.cloud.identitytoolkit.v1.AuthenticationService.SignInWithPassword\"",
        "resource.labels.credential_id=\"apikey:${var.operator_google_monitoring.browser_key_uid}\"",
        "metric.labels.response_code_class=\"4xx\"",
      ]
    }
    enrollment = {
      label = "authenticator enrollment 4xx"
      filters = concat(local.totp_failures, [
        "metric.type=\"identitytoolkit.googleapis.com/mfa/totp/enrollment_attempt_count\"",
      ])
    }
    challenge = {
      label = "authenticator sign-in 4xx"
      filters = concat(local.totp_failures, [
        "metric.type=\"identitytoolkit.googleapis.com/mfa/totp/sign_in_challenge_attempt_count\"",
      ])
    }
  }
}

resource "google_monitoring_alert_policy" "operator_google" {
  for_each              = local.google_failure_signals
  project               = local.project
  display_name          = "Staging operator ${each.value.label}"
  combiner              = "OR"
  enabled               = true
  severity              = "WARNING"
  notification_channels = [var.operator_notification_channel]

  # Sparse frontend counts can leave one incident open across all admin routes.
  # This timeout starts after Monitoring detects missing data.
  dynamic "alert_strategy" {
    for_each = each.key == "edge" ? [1] : []
    content {
      auto_close = "1800s"
    }
  }

  conditions {
    display_name = "Five or more responses in five minutes"
    condition_threshold {
      filter = join(" AND ", concat([
        "resource.labels.project_id=\"${local.project}\"",
      ], each.value.filters))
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

  lifecycle {
    precondition {
      condition     = local.monitored_pair
      error_message = "Configure both operator services and the approved staging notification channel before Google alerts."
    }
  }
}
