# Reserve the sign-in backend first. Its numeric ID is needed to configure
# the issuer's IAP audience before the issuer can start.
variable "issuer_bootstrap" {
  description = "Prepare the issuer identity, empty config secret and IAP backend without releasing a service."
  type        = bool
  default     = false
  nullable    = false
}

variable "issuer_release" {
  description = "Reviewed operator-identity digest and numeric staging issuer config version."
  type        = object({ image = string, version = string })
  default     = null

  validation {
    condition = var.issuer_release == null ? true : (
      can(regex("^us-central1-docker[.]pkg[.]dev/principle-staging-202611/staging-admin-images/operator-identity@sha256:[0-9a-f]{64}$", var.issuer_release.image)) &&
      can(regex("^[1-9][0-9]*$", var.issuer_release.version))
    )
    error_message = "Require the staging operator-identity digest and a positive numeric issuer config version."
  }
}

locals {
  issuer_name     = "principle-staging-admin-identity"
  issuer_prepared = var.issuer_bootstrap ? 1 : 0
  services_paired = var.issuer_bootstrap && var.issuer_release != null && var.release != null
  issuer_enabled  = local.services_paired ? 1 : 0
  monitored_pair  = local.services_paired && var.operator_notification_channel != null
  reviewer_count  = local.monitored_pair ? nonsensitive(length(var.operators)) : 0
}

resource "google_service_account" "issuer" {
  count      = local.issuer_prepared
  account_id = "stage-admin-identity"
}

resource "google_secret_manager_secret" "issuer" {
  count     = local.issuer_prepared
  secret_id = "staging-admin-identity-config"
  replication {
    auto {}
  }
}

resource "google_compute_backend_service" "issuer" {
  count                 = local.issuer_prepared
  name                  = local.issuer_name
  load_balancing_scheme = "EXTERNAL_MANAGED"
  protocol              = "HTTP"

  dynamic "backend" {
    for_each = google_compute_region_network_endpoint_group.issuer
    content {
      group = backend.value.id
    }
  }

  iap {
    enabled = true
  }
}

output "issuer_audience_backend_id" {
  description = "Numeric sign-in backend ID for the issuer's IAP audience."
  value       = one(google_compute_backend_service.issuer[*].generated_id)
}

# Account lookup requires independent verification of the tenant boundary.
# Neither the panel nor its deployment identity receives issuer privileges.
resource "google_secret_manager_secret_iam_member" "issuer" {
  count     = local.issuer_enabled
  secret_id = google_secret_manager_secret.issuer[0].id
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.issuer[0].email}"
}

resource "google_project_iam_member" "issuer" {
  count   = local.issuer_enabled
  project = local.project
  role    = "roles/cloudsql.client"
  member  = "serviceAccount:${google_service_account.issuer[0].email}"
  condition {
    title      = "staging-prisma-instance-only"
    expression = "resource.name == 'projects/principle-staging-202611/instances/principle-staging-prisma'"
  }
}

# OpenTofu retains ownership of the issuer image and traffic. The separate
# panel workflow must never advance either of them.
resource "google_cloud_run_v2_service" "issuer" {
  count                = local.issuer_enabled
  name                 = local.issuer_name
  location             = "us-central1"
  ingress              = "INGRESS_TRAFFIC_INTERNAL_LOAD_BALANCER"
  deletion_protection  = true
  default_uri_disabled = true

  template {
    service_account = google_service_account.issuer[0].email
    timeout         = "30s"
    scaling { max_instance_count = 1 }
    vpc_access {
      egress = "PRIVATE_RANGES_ONLY"
      network_interfaces {
        network    = "principle-staging-app"
        subnetwork = "principle-staging-app-central"
      }
    }
    containers {
      image = var.issuer_release.image
      ports { container_port = 8080 }
      env {
        name  = "OPERATOR_ENV"
        value = "staging"
      }
      dynamic "env" {
        for_each = var.operator_directory ? [1] : []
        content {
          name  = "OPERATOR_DIRECTORY"
          value = "enabled"
        }
      }
      volume_mounts {
        name       = "config"
        mount_path = "/var/run/operator-identity"
      }
      startup_probe {
        period_seconds    = 5
        failure_threshold = 24
        tcp_socket { port = 8080 }
      }
    }
    volumes {
      name = "config"
      secret {
        secret = google_secret_manager_secret.issuer[0].secret_id
        items {
          version = var.issuer_release.version
          path    = "config.json"
        }
      }
    }
  }

  depends_on = [google_secret_manager_secret_iam_member.issuer, google_project_iam_member.issuer]
}

resource "google_compute_region_network_endpoint_group" "issuer" {
  count                 = local.issuer_enabled
  name                  = local.issuer_name
  region                = "us-central1"
  network_endpoint_type = "SERVERLESS"
  cloud_run {
    service = google_cloud_run_v2_service.issuer[0].name
  }
}

resource "google_cloud_run_v2_service_iam_member" "issuer_invoker" {
  count    = local.issuer_enabled
  project  = local.project
  location = "us-central1"
  name     = google_cloud_run_v2_service.issuer[0].name
  role     = "roles/run.invoker"
  member   = "serviceAccount:service-819610010044@gcp-sa-iap.iam.gserviceaccount.com"
}

resource "google_iap_web_backend_service_iam_member" "issuer_reviewer" {
  count               = local.reviewer_count
  project             = local.project
  web_backend_service = google_compute_backend_service.issuer[0].name
  role                = "roles/iap.httpsResourceAccessor"
  member              = var.operators[count.index]
  depends_on          = [google_monitoring_alert_policy.operator_spike, google_monitoring_alert_policy.operator_control]
}
