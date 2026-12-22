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
    prefix = "cloud-run/baseline"
  }
}

locals {
  project = "principle-staging-202611"
  region  = "us-central1"
}

provider "google" {
  project = local.project
  region  = local.region
}

variable "jobs" {
  description = "Reviewed catalog ID and baseline pins. An empty map provisions no jobs."
  type = map(object({
    image            = string
    approval_version = string
    logins_version   = string
    allow_deletion   = optional(bool, false)
  }))
  default  = {}
  nullable = false

  validation {
    condition = alltrue([
      for mode in keys(var.jobs) : contains(["source-ids", "capture", "restore-ids", "compare"], mode)
    ])
    error_message = "Use source-ids or capture for the source, restore-ids or compare for the isolated restore."
  }

  validation {
    condition = alltrue([
      for job in var.jobs :
      can(regex("^us-central1-docker[.]pkg[.]dev/principle-staging-202611/staging-app-images/staging-baseline@sha256:[0-9a-f]{64}$", job.image))
    ])
    error_message = "Pin the staging baseline image by its immutable digest."
  }

  validation {
    condition     = length(distinct([for job in var.jobs : try(job.image, null)])) <= 1
    error_message = "All jobs must use the same reviewed baseline image."
  }

  validation {
    condition     = alltrue([for job in var.jobs : can(regex("^[1-9][0-9]*$", job.approval_version))])
    error_message = "Pin a positive numeric approval secret version for each job."
  }

  validation {
    condition     = alltrue([for job in var.jobs : can(regex("^[1-9][0-9]*$", job.logins_version))])
    error_message = "Pin a positive numeric login secret version for each job."
  }
}

# Each mode names its own existing identity and secret pair. This root only
# defines jobs. Execution and access grants require separate approvals.
resource "google_cloud_run_v2_job" "baseline" {
  for_each = var.jobs

  project             = local.project
  location            = local.region
  name                = "principle-staging-baseline-${each.key}"
  deletion_protection = !each.value.allow_deletion

  template {
    task_count  = 1
    parallelism = 1

    template {
      service_account = "stage-baseline-${each.key}@${local.project}.iam.gserviceaccount.com"
      max_retries     = 0
      timeout         = "600s"

      vpc_access {
        egress = "PRIVATE_RANGES_ONLY"
        network_interfaces {
          network    = "principle-staging-app"
          subnetwork = "principle-staging-app-central"
        }
      }

      containers {
        image = each.value.image
        resources {
          limits = {
            cpu    = "1"
            memory = "1Gi"
          }
        }
        volume_mounts {
          name       = "approval"
          mount_path = "/var/run/check"
        }
        volume_mounts {
          name       = "logins"
          mount_path = "/var/run/logins"
        }
      }

      volumes {
        name = "approval"
        secret {
          secret = "staging-baseline-${each.key}-approval"
          items {
            path    = "approval.json"
            version = each.value.approval_version
          }
        }
      }

      volumes {
        name = "logins"
        secret {
          secret = "staging-baseline-${each.key}-logins"
          items {
            path    = "passwords"
            version = each.value.logins_version
          }
        }
      }
    }
  }
}
