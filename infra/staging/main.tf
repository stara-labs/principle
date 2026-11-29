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
  description = "Immutable image built from the merged main revision."
  validation {
    condition     = can(regex("^us-central1-docker\\.pkg\\.dev/principle-staging-202611/staging-images/marker@sha256:[0-9a-f]{64}$", var.image))
    error_message = "Use a digest from the new staging-only image repository."
  }
}

provider "google" {
  project = "principle-staging-202611"
  region  = "us-central1"
}

resource "google_cloud_run_v2_service" "marker" {
  name                = "principle-staging-marker"
  location            = "us-central1"
  ingress             = "INGRESS_TRAFFIC_ALL"
  deletion_protection = true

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
