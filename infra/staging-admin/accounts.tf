# Prepare an empty IAP backend first. Its numeric ID is the audience required
# by the service, so a credential version cannot precede this step.
variable "accounts_bootstrap" {
  type     = bool
  default  = false
  nullable = false
}

variable "accounts_release" {
  description = "Reviewed operator-accounts image and numbered private configuration."
  type        = object({ image = string, version = string })
  default     = null

  validation {
    condition = var.accounts_release == null ? true : (
      can(regex("^us-central1-docker[.]pkg[.]dev/principle-staging-202611/staging-admin-images/operator-accounts@sha256:[0-9a-f]{64}$", var.accounts_release.image)) &&
      can(regex("^[1-9][0-9]*$", var.accounts_release.version))
    )
    error_message = "Require the isolated staging accounts digest and a positive config version."
  }
}

variable "operator_directory" {
  description = "Switch the panel and issuer together after qualifying the account service."
  type        = bool
  default     = false
  nullable    = false
}

variable "accounts_operators" {
  description = "Separately approved subset of existing named staging operators."
  type        = list(string)
  nullable    = false
  default     = []
  sensitive   = true
}

locals {
  accounts_name     = "principle-staging-admin-accounts"
  accounts_prepared = var.accounts_bootstrap ? 1 : 0
  accounts_enabled  = var.accounts_bootstrap && local.monitored_pair && var.accounts_release != null
  accounts_count    = local.accounts_enabled ? 1 : 0
  accounts_members  = nonsensitive(length(var.accounts_operators))
}

resource "google_service_account" "accounts" {
  count      = local.accounts_prepared
  account_id = "stage-admin-accounts"
}

resource "google_secret_manager_secret" "accounts" {
  count     = local.accounts_prepared
  secret_id = "staging-admin-accounts-config"
  replication {
    auto {}
  }
}

resource "google_compute_backend_service" "accounts" {
  count                  = local.accounts_prepared
  name                   = local.accounts_name
  load_balancing_scheme  = "EXTERNAL_MANAGED"
  protocol               = "HTTP"
  custom_request_headers = ["X-Principle-Client-IP:{client_ip_address}"]

  dynamic "backend" {
    for_each = google_compute_region_network_endpoint_group.accounts
    content {
      group = backend.value.id
    }
  }

  iap {
    enabled = true
  }
}

output "accounts_audience_backend_id" {
  description = "Numeric backend ID for the account service IAP audience."
  value       = one(google_compute_backend_service.accounts[*].generated_id)
}

# Identity Platform permissions belong on the approved tenant only.
# Neither this root nor the account service can delegate them.
resource "google_secret_manager_secret_iam_member" "accounts" {
  count     = local.accounts_count
  secret_id = google_secret_manager_secret.accounts[0].id
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.accounts[0].email}"
}

resource "google_project_iam_member" "accounts" {
  count   = local.accounts_count
  project = local.project
  role    = "roles/cloudsql.client"
  member  = "serviceAccount:${google_service_account.accounts[0].email}"
  condition {
    title      = "staging-prisma-instance-only"
    expression = "resource.name == 'projects/principle-staging-202611/instances/principle-staging-prisma'"
  }
}

# The automatic panel release must never advance this service.
resource "google_cloud_run_v2_service" "accounts" {
  count                = local.accounts_count
  name                 = local.accounts_name
  location             = "us-central1"
  ingress              = "INGRESS_TRAFFIC_INTERNAL_LOAD_BALANCER"
  deletion_protection  = true
  default_uri_disabled = true

  template {
    service_account = google_service_account.accounts[0].email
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
      image = var.accounts_release.image
      ports { container_port = 8080 }
      env {
        name  = "OPERATOR_ENV"
        value = "staging"
      }
      volume_mounts {
        name       = "config"
        mount_path = "/var/run/operator-accounts"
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
        secret = google_secret_manager_secret.accounts[0].secret_id
        items {
          version = var.accounts_release.version
          path    = "config.json"
        }
      }
    }
  }

  depends_on = [google_secret_manager_secret_iam_member.accounts, google_project_iam_member.accounts]
}

resource "google_compute_region_network_endpoint_group" "accounts" {
  count                 = local.accounts_count
  name                  = local.accounts_name
  region                = "us-central1"
  network_endpoint_type = "SERVERLESS"
  cloud_run {
    service = google_cloud_run_v2_service.accounts[0].name
  }
}

resource "google_cloud_run_v2_service_iam_member" "accounts_invoker" {
  count    = local.accounts_count
  project  = local.project
  location = "us-central1"
  name     = google_cloud_run_v2_service.accounts[0].name
  role     = "roles/run.invoker"
  member   = "serviceAccount:service-819610010044@gcp-sa-iap.iam.gserviceaccount.com"
}

resource "google_iap_web_backend_service_iam_member" "accounts_reviewer" {
  count               = var.operator_directory ? local.accounts_members : 0
  project             = local.project
  web_backend_service = google_compute_backend_service.accounts[0].name
  role                = "roles/iap.httpsResourceAccessor"
  member              = var.accounts_operators[count.index]
  depends_on          = [google_monitoring_alert_policy.operator_spike, google_monitoring_alert_policy.operator_control]
}
