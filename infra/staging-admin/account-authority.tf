# This switch prepares an unbound role and monitoring. Only the separately
# reviewed tenant policy operation can grant the permission.
variable "prepare_accounts_tenant_update" {
  description = "Prepare tenant-scoped operator account setup after directory qualification."
  type        = bool
  default     = false
  nullable    = false
}

locals {
  authority_count = var.prepare_accounts_tenant_update ? 1 : 0
  tenant_id       = try(var.operator_google_monitoring.tenant_id, "")
  tenant_path     = "projects/${local.project}/tenants/${local.tenant_id}"
}

# Match the configuration methods, not the shared tenants.update permission.
# A legitimate password setup uses SetAccountInfo and must not trip this alert.
resource "google_logging_metric" "tenant_admin" {
  count   = local.authority_count
  project = local.project
  name    = "staging_operator_tenant_admin"
  filter  = <<-FILTER
    log_id("cloudaudit.googleapis.com/activity")
    AND resource.type="identitytoolkit_tenant"
    AND resource.labels.project_id="${local.project}"
    AND resource.labels.tenant_name=("${local.tenant_path}" OR "projects/819610010044/tenants/${local.tenant_id}" OR "${local.tenant_id}")
    AND protoPayload.serviceName="identitytoolkit.googleapis.com"
    AND protoPayload.methodName=(
      "google.cloud.identitytoolkit.admin.v2.TenantManagementService.UpdateTenant" OR
      "google.cloud.identitytoolkit.admin.v2.TenantManagementService.DeleteTenant" OR
      "google.cloud.identitytoolkit.admin.v2.ProjectConfigService.SetIamPolicy"
    )
  FILTER

  metric_descriptor {
    metric_kind = "DELTA"
    value_type  = "INT64"
    unit        = "1"
  }

  lifecycle {
    precondition {
      condition     = local.accounts_enabled && var.operator_directory && var.operator_google_monitoring != null
      error_message = "Require the monitored account service, operator directory and exact operator tenant."
    }
  }
}

resource "google_monitoring_alert_policy" "tenant_admin" {
  count                 = local.authority_count
  project               = local.project
  display_name          = "Staging operator tenant configuration or IAM activity"
  combiner              = "OR"
  enabled               = true
  severity              = "CRITICAL"
  notification_channels = [var.operator_notification_channel]

  conditions {
    display_name = "Review every operator tenant administration event"
    condition_threshold {
      filter = join(" AND ", [
        "resource.type=\"identitytoolkit_tenant\"",
        "resource.labels.project_id=\"${local.project}\"",
        "metric.type=\"logging.googleapis.com/user/${google_logging_metric.tenant_admin[0].name}\""
      ])
      comparison      = "COMPARISON_GT"
      threshold_value = 0
      duration        = "0s"
      aggregations {
        alignment_period     = "60s"
        per_series_aligner   = "ALIGN_SUM"
        cross_series_reducer = "REDUCE_SUM"
      }
    }
  }

  alert_strategy { auto_close = "1800s" }
}

# Never expand the existing user role or bind this role at project level.
resource "google_project_iam_custom_role" "account_setup" {
  count       = local.authority_count
  project     = local.project
  role_id     = "PrincipleStagingOperatorAccountSetup"
  title       = "Staging operator password setup"
  description = "Only on the staging operator tenant for its dedicated Accounts service. Never grant at project scope."
  permissions = ["identitytoolkit.tenants.update"]
  stage       = "GA"

  # Revoke and verify the tenant binding before separately reviewing retirement.
  lifecycle { prevent_destroy = true }
  depends_on = [google_monitoring_alert_policy.tenant_admin]
}

output "account_setup" {
  description = "Binding inputs for the separate tenant policy review. No access is granted by this output."
  sensitive   = true
  value = var.prepare_accounts_tenant_update ? {
    tenant       = local.tenant_path
    principal    = "serviceAccount:${one(google_service_account.accounts[*].email)}"
    role         = google_project_iam_custom_role.account_setup[0].name
    metric       = google_logging_metric.tenant_admin[0].name
    log_filter   = google_logging_metric.tenant_admin[0].filter
    alert_filter = google_monitoring_alert_policy.tenant_admin[0].conditions[0].condition_threshold[0].filter
    alert        = google_monitoring_alert_policy.tenant_admin[0].name
    channel      = var.operator_notification_channel
  } : null
}
