terraform {
  required_version = "= 1.13.10"
  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "= 8.12.0"
    }
  }
  backend "gcs" {
    bucket = "principle-staging-202611-app-tofu-state"
    prefix = "cloud-run/operator"
  }
}
provider "google" {
  project                         = "principle-staging-202611"
  region                          = "us-central1"
  add_terraform_attribution_label = false
}
locals {
  name           = "principle-staging-admin"
  host           = "admin.staging.principle.tax"
  project        = "principle-staging-202611"
  enabled        = var.release == null ? 0 : 1
  panel_template = try(var.release.observed_template, null)
}
variable "release" {
  # Preserve observed metadata during monitoring-only plans. The template
  # can belong to a non-serving revision after a no-traffic release or drill.
  type = object({
    image   = string
    version = string
    observed_template = optional(object({
      revision       = string
      gcloud_version = string
    }))
  })
  default = null
  validation {
    condition     = var.release == null ? true : can(regex("^us-central1-docker[.]pkg[.]dev/principle-staging-202611/staging-admin-images/admin@sha256:[0-9a-f]{64}$", var.release.image)) && can(regex("^[1-9][0-9]*$", var.release.version))
    error_message = "Require a staging admin digest and numeric pinned version."
  }
  validation {
    condition = try(var.release.observed_template, null) == null || (
      can(regex("^principle-staging-admin-(restore-[a-f0-9]{8}|r[1-9][0-9]*-[1-9][0-9]*)$", var.release.observed_template.revision)) &&
      can(regex("^[0-9]+[.][0-9]+[.][0-9]+$", var.release.observed_template.gcloud_version))
    )
    error_message = "Use the observed panel template revision and numeric gcloud version together."
  }
}
variable "operators" {
  type      = list(string)
  default   = []
  sensitive = true
  validation {
    condition     = length(var.operators) <= 2 && length(distinct(var.operators)) == length(var.operators) && alltrue([for v in var.operators : can(regex("^user:[a-z0-9._-]+@stara[.]co$", v))])
    error_message = "Only individual approved Stara users are eligible."
  }
}
resource "google_service_account" "runtime" { account_id = "stage-admin-runtime" }
resource "google_service_account" "release" { account_id = "stage-admin-release" }
resource "google_artifact_registry_repository" "images" {
  location      = "us-central1"
  repository_id = "staging-admin-images"
  format        = "DOCKER"
  docker_config { immutable_tags = true }
}
resource "google_artifact_registry_repository_iam_member" "publish" {
  repository = google_artifact_registry_repository.images.name
  location   = "us-central1"
  role       = "roles/artifactregistry.writer"
  member     = "serviceAccount:${google_service_account.release.email}"
}
resource "google_secret_manager_secret" "config" {
  secret_id = "staging-admin-config"
  replication {
    auto {}
  }
}
resource "google_secret_manager_secret_iam_member" "config" {
  count     = local.enabled
  secret_id = google_secret_manager_secret.config.id
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.runtime.email}"
}
resource "google_project_iam_member" "sql" {
  count   = local.enabled
  project = local.project
  role    = "roles/cloudsql.client"
  member  = "serviceAccount:${google_service_account.runtime.email}"
  condition {
    title      = "staging-prisma-instance-only"
    expression = "resource.name == 'projects/principle-staging-202611/instances/principle-staging-prisma'"
  }
}
resource "google_cloud_run_v2_service" "admin" {
  count                = local.enabled
  name                 = local.name
  location             = "us-central1"
  ingress              = "INGRESS_TRAFFIC_INTERNAL_LOAD_BALANCER"
  deletion_protection  = true
  default_uri_disabled = true
  client               = local.panel_template == null ? null : "gcloud"
  client_version       = try(local.panel_template.gcloud_version, null)
  template {
    revision        = try(local.panel_template.revision, null)
    service_account = google_service_account.runtime.email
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
      image = var.release.image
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
        mount_path = "/var/run/operator"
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
        secret = google_secret_manager_secret.config.secret_id
        items {
          version = var.release.version
          path    = "config.json"
        }
      }
    }
  }
  lifecycle {
    ignore_changes = [template[0].containers[0].image, traffic]
  }
  depends_on = [google_secret_manager_secret_iam_member.config, google_project_iam_member.sql]
}
resource "google_service_account_iam_member" "attach" {
  count              = local.federated
  service_account_id = google_service_account.runtime.name
  role               = "roles/iam.serviceAccountUser"
  member             = "serviceAccount:${google_service_account.release.email}"
}
# Bind this custom role only on the panel. Run Developer also allows
# direct invocation and deletion. IAP remains the sole invoker.
resource "google_project_iam_custom_role" "panel_release" {
  count   = local.federated
  project = local.project
  role_id = "PrincipleStagePanelRelease"
  title   = "Deploy the staging operator panel"
  permissions = [
    "run.services.get",
    "run.services.update",
    "run.revisions.get",
  ]
}
resource "google_cloud_run_v2_service_iam_member" "deploy" {
  count    = local.federated
  location = "us-central1"
  name     = google_cloud_run_v2_service.admin[0].name
  role     = google_project_iam_custom_role.panel_release[0].name
  member   = "serviceAccount:${google_service_account.release.email}"
}
