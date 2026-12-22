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
    prefix = "cloud-run/bootstrap"
  }
}

variable "image" {
  type        = string
  description = "Verified immutable image already on the marker service."
  validation {
    condition     = can(regex("^us-central1-docker\\.pkg\\.dev/principle-staging-202611/staging-images/marker@sha256:[0-9a-f]{64}$", var.image))
    error_message = "Use the observed image digest from the staging marker repository."
  }
}

variable "observed_gcloud_version" {
  type        = string
  description = "Verified gcloud version from the existing marker service."
  nullable    = false
  validation {
    condition     = can(regex("^[0-9]+[.][0-9]+[.][0-9]+$", var.observed_gcloud_version))
    error_message = "Supply the observed three-part gcloud version."
  }
}

variable "release_marker_protection" {
  type        = bool
  description = "Set only for the separately reviewed marker protection release."
  default     = false
  nullable    = false
}

provider "google" {
  project = "principle-staging-202611"
  region  = "us-central1"
}

resource "google_cloud_run_v2_service" "marker" {
  name                 = "principle-staging-marker"
  location             = "us-central1"
  ingress              = "INGRESS_TRAFFIC_INTERNAL_ONLY"
  default_uri_disabled = true
  client               = "gcloud"
  client_version       = var.observed_gcloud_version
  deletion_protection  = !var.release_marker_protection

  # Replacing or deleting the service belongs to a later review.
  lifecycle {
    prevent_destroy = true
  }

  template {
    service_account = "stage-runtime@principle-staging-202611.iam.gserviceaccount.com"
    timeout         = "15s"

    scaling {
      min_instance_count = 0
      max_instance_count = 1
    }

    containers {
      image = var.image

      ports {
        container_port = 8080
      }

      startup_probe {
        timeout_seconds   = 2
        period_seconds    = 5
        failure_threshold = 8
        http_get {
          path = "/commit.txt"
          port = 8080
        }
      }

      resources {
        cpu_idle = true
        limits = {
          cpu    = "1"
          memory = "256Mi"
        }
      }
    }
  }
}
