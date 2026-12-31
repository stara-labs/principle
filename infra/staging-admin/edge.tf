resource "google_compute_region_network_endpoint_group" "admin" {
  count                 = local.enabled
  name                  = local.name
  region                = "us-central1"
  network_endpoint_type = "SERVERLESS"
  cloud_run {
    service = google_cloud_run_v2_service.admin[0].name
  }
}

resource "google_compute_backend_service" "edge" {
  name                  = local.name
  load_balancing_scheme = "EXTERNAL_MANAGED"
  protocol              = "HTTP"

  dynamic "backend" {
    for_each = google_compute_region_network_endpoint_group.admin
    content {
      group = backend.value.id
    }
  }

  iap {
    enabled = true
  }
}

resource "google_cloud_run_v2_service_iam_member" "iap_invoker" {
  count    = local.enabled
  project  = local.project
  location = "us-central1"
  name     = google_cloud_run_v2_service.admin[0].name
  role     = "roles/run.invoker"
  member   = "serviceAccount:service-819610010044@gcp-sa-iap.iam.gserviceaccount.com"
}

resource "google_iap_web_backend_service_iam_member" "reviewer" {
  count               = local.reviewer_count
  project             = local.project
  web_backend_service = google_compute_backend_service.edge.name
  role                = "roles/iap.httpsResourceAccessor"
  member              = var.operators[count.index]
  depends_on          = [google_monitoring_alert_policy.operator_spike, google_monitoring_alert_policy.operator_control]
}

resource "google_compute_url_map" "edge" {
  name = local.name
  default_url_redirect {
    host_redirect = local.host
    strip_query   = true
  }

  host_rule {
    hosts        = [local.host]
    path_matcher = "staging"
  }
  path_matcher {
    name            = "staging"
    default_service = google_compute_backend_service.edge.id

    dynamic "path_rule" {
      for_each = local.services_paired ? google_compute_backend_service.issuer : []
      content {
        paths   = ["/internal/sign-in", "/internal/sign-in/*"]
        service = path_rule.value.id
      }
    }

    dynamic "path_rule" {
      for_each = local.accounts_enabled ? google_compute_backend_service.accounts : []
      content {
        paths   = ["/internal/operators", "/internal/operators/*"]
        service = path_rule.value.id
      }
    }
  }

  # Check even bootstrap plans, where there are no services or reviewers.
  lifecycle {
    precondition {
      condition     = var.accounts_release == null || local.accounts_enabled
      error_message = "Prepare the account backend and monitored services before releasing accounts."
    }
    precondition {
      condition     = !var.operator_directory || local.accounts_enabled
      error_message = "Require the account service before switching the panel and issuer."
    }
    precondition {
      condition = local.accounts_members == 0 || (
        var.operator_directory && var.operator_google_monitoring != null &&
        length(distinct(var.accounts_operators)) == local.accounts_members &&
        alltrue([for member in var.accounts_operators : contains(var.operators, member)])
      )
      error_message = "Admit only separately approved, distinct operators after the directory switch and Google alert setup."
    }
    precondition {
      condition     = var.issuer_release == null || local.services_paired
      error_message = "Prepare the issuer backend and specify the panel release before releasing the issuer."
    }
    precondition {
      condition     = var.operator_notification_channel == null || local.services_paired
      error_message = "Prepare both services before configuring the operator alerts."
    }
    precondition {
      condition     = length(var.operators) == 0 || local.monitored_pair
      error_message = "Release both services and qualify the staging alert channel before admitting operators."
    }
  }
}

resource "google_compute_managed_ssl_certificate" "edge" {
  name = local.name
  managed {
    domains = [local.host]
  }
}

resource "google_compute_ssl_policy" "edge" {
  name            = local.name
  profile         = "MODERN"
  min_tls_version = "TLS_1_2"
}

resource "google_compute_target_https_proxy" "edge" {
  name             = local.name
  url_map          = google_compute_url_map.edge.id
  ssl_certificates = [google_compute_managed_ssl_certificate.edge.id]
  ssl_policy       = google_compute_ssl_policy.edge.id
}

resource "google_compute_global_forwarding_rule" "https" {
  name                  = local.name
  target                = google_compute_target_https_proxy.edge.id
  ip_address            = google_compute_global_address.edge.address
  port_range            = "443"
  load_balancing_scheme = "EXTERNAL_MANAGED"

  depends_on = [
    google_iap_web_backend_service_iam_member.reviewer,
    google_cloud_run_v2_service_iam_member.iap_invoker,
    google_iap_web_backend_service_iam_member.issuer_reviewer,
    google_cloud_run_v2_service_iam_member.issuer_invoker,
  ]
}

output "staging_a_record" {
  description = "Reserved IPv4 for the staging DNS A record."
  value       = google_compute_global_address.edge.address
}
resource "google_compute_global_address" "edge" { name = local.name }
output "audience_backend_id" { value = google_compute_backend_service.edge.generated_id }
