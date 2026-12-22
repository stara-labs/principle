terraform {
  required_version = "= 1.13.10"
  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "= 8.12.0"
    }
  }
  backend "gcs" {
    bucket = "principle-staging-202611-tofu-state"
    prefix = "staging-edge"
  }
}

provider "google" {
  project                         = "principle-staging-202611"
  region                          = "us-central1"
  add_terraform_attribution_label = false
}

locals {
  name      = "principle-staging-edge"
  host      = "staging.principle.tax"
  project   = "principle-staging-202611"
  app       = "principle-staging-app"
  iap_agent = "serviceAccount:service-819610010044@gcp-sa-iap.iam.gserviceaccount.com"
}

variable "staging_iap_member" {
  type        = string
  sensitive   = true
  description = "Approved Google account for the first staging browser check."
  validation {
    condition     = can(regex("^user:[^@]+@stara[.]co$", var.staging_iap_member))
    error_message = "Provide one approved Stara organization user."
  }
}

data "google_compute_global_address" "edge" {
  name = local.name
}

# Keep the legacy addresses until the separate marker retirement plan.
resource "google_compute_region_network_endpoint_group" "marker" {
  name                  = local.name
  region                = "us-central1"
  network_endpoint_type = "SERVERLESS"
  cloud_run {
    service = "principle-staging-marker"
  }
}

resource "google_compute_backend_service" "edge" {
  name                  = local.name
  load_balancing_scheme = "EXTERNAL_MANAGED"
  protocol              = "HTTP"

  backend {
    group = google_compute_region_network_endpoint_group.app.id
  }

  iap {
    enabled = true
  }
}

resource "google_cloud_run_v2_service_iam_member" "iap_invoker" {
  project  = local.project
  location = "us-central1"
  name     = "principle-staging-marker"
  role     = "roles/run.invoker"
  member   = local.iap_agent
}

resource "google_iap_web_backend_service_iam_member" "reviewer" {
  project             = local.project
  web_backend_service = google_compute_backend_service.edge.name
  role                = "roles/iap.httpsResourceAccessor"
  member              = var.staging_iap_member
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
  ip_address            = data.google_compute_global_address.edge.address
  port_range            = "443"
  load_balancing_scheme = "EXTERNAL_MANAGED"

  depends_on = [
    google_iap_web_backend_service_iam_member.reviewer,
    google_cloud_run_v2_service_iam_member.app_iap_invoker,
  ]
}

output "staging_a_record" {
  description = "Reserved IPv4 for the staging DNS A record."
  value       = data.google_compute_global_address.edge.address
}
