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
    prefix = "cloud-run/app"
  }
}

locals {
  project = "principle-staging-202611"
  region  = "us-central1"
  # The staging-database root owns this private instance.
  prisma_instance = "principle-staging-prisma"
}

provider "google" {
  project = local.project
  region  = local.region
}

variable "app_release" {
  description = "The current staging release with its observed revision, clients and separate credential pins."
  type = object({
    observed_release = object({
      revision                 = string
      service_gcloud_version   = string
      migration_gcloud_version = string
      smoke_gcloud_version     = string
    })
    image                           = string
    migration_image                 = string
    prisma_runtime_secret_version   = string
    prisma_migration_secret_version = string
    # Reject old transition plans instead of silently dropping this input.
    runtime_transition = optional(string, "prisma")
  })

  validation {
    condition = (
      can(regex("^us-central1-docker\\.pkg\\.dev/principle-staging-202611/staging-app-images/app@sha256:[0-9a-f]{64}$", var.app_release.image)) &&
      can(regex("^us-central1-docker\\.pkg\\.dev/principle-staging-202611/staging-app-images/database-tools@sha256:[0-9a-f]{64}$", var.app_release.migration_image)) &&
      can(regex("^[1-9][0-9]*$", var.app_release.prisma_runtime_secret_version)) &&
      can(regex("^[1-9][0-9]*$", var.app_release.prisma_migration_secret_version))
    )
    error_message = "Use dedicated staging app and database-tools digests and two numeric database secret version references."
  }

  validation {
    condition     = try(var.app_release.runtime_transition, null) == "prisma"
    error_message = "The original database and intermediate runtime phases are retired."
  }

  validation {
    condition = (
      can(regex("^principle-staging-app-[1-9][0-9]*-[1-9][0-9]*$", var.app_release.observed_release.revision)) &&
      alltrue([
        for version in [
          var.app_release.observed_release.service_gcloud_version,
          var.app_release.observed_release.migration_gcloud_version,
          var.app_release.observed_release.smoke_gcloud_version
        ] : can(regex("^[0-9]+[.][0-9]+[.][0-9]+$", version))
      ])
    )
    error_message = "Supply the exact serving release revision and all three observed gcloud versions."
  }
}

locals {
  observed = var.app_release.observed_release
}

variable "network_name" {
  type        = string
  description = "Existing staging VPC with approved private services access for Cloud SQL."
  validation {
    condition     = can(regex("^principle-staging-[a-z0-9-]+$", var.network_name))
    error_message = "Select an explicitly named Principle staging VPC."
  }
}

variable "subnet_name" {
  type        = string
  description = "Approved us-central1 subnet on the staging VPC for Direct VPC egress."
  validation {
    condition     = can(regex("^principle-staging-[a-z0-9-]+$", var.subnet_name))
    error_message = "Select an explicitly named Principle staging subnet."
  }
}

resource "google_artifact_registry_repository" "app" {
  location      = local.region
  repository_id = "staging-app-images"
  format        = "DOCKER"
  docker_config {
    immutable_tags = true
  }
}

resource "google_service_account" "runtime" {
  account_id   = "stage-app-runtime"
  display_name = "Principle staging app runtime"
}

resource "google_service_account" "migration" {
  account_id   = "stage-app-migration"
  display_name = "Principle staging app migration"
}

# Retire the logical database with its stopped parent. A separate DROP
# would require the original server to accept connections again.
removed {
  from = google_sql_database.app
  lifecycle {
    destroy = false
  }
}

# Preserve the existing indexed workload addresses throughout retirement.
resource "google_cloud_run_v2_service" "app" {
  count = 1

  name                = "principle-staging-app"
  location            = local.region
  ingress             = "INGRESS_TRAFFIC_INTERNAL_LOAD_BALANCER"
  client              = "gcloud"
  client_version      = local.observed.service_gcloud_version
  deletion_protection = true

  template {
    revision        = local.observed.revision
    service_account = google_service_account.runtime.email
    timeout         = "15s"

    scaling {
      min_instance_count = 0
      max_instance_count = 1
    }

    vpc_access {
      egress = "PRIVATE_RANGES_ONLY"
      network_interfaces {
        network    = var.network_name
        subnetwork = var.subnet_name
      }
    }

    containers {
      image = var.app_release.image
      ports {
        container_port = 8080
      }
      env {
        name  = "CLOUD_SQL_INSTANCE"
        value = local.prisma_connection
      }
      env {
        name = "DATABASE_URL"
        value_source {
          secret_key_ref {
            secret  = "projects/819610010044/secrets/${local.prisma_runtime_secret}"
            version = var.app_release.prisma_runtime_secret_version
          }
        }
      }
      startup_probe {
        timeout_seconds   = 2
        period_seconds    = 5
        failure_threshold = 24
        http_get {
          path = "/health"
          port = 8080
        }
      }
      resources {
        cpu_idle = true
        limits = {
          cpu    = "1"
          memory = "512Mi"
        }
      }
    }
  }

  # OpenTofu owns the workload configuration; the release workflow alone
  # advances the image digest after bootstrap.
  lifecycle {
    ignore_changes = [template[0].containers[0].image]
  }

  depends_on = [
    google_secret_manager_secret_iam_member.prisma_runtime,
    google_project_iam_member.app_cloudsql_client
  ]
}

resource "google_cloud_run_v2_job" "migration" {
  count = 1

  name                = "principle-staging-app-migration"
  location            = local.region
  client              = "gcloud"
  client_version      = local.observed.migration_gcloud_version
  deletion_protection = true

  template {
    task_count  = 1
    parallelism = 1
    template {
      service_account = google_service_account.migration.email
      max_retries     = 0
      timeout         = "300s"

      vpc_access {
        egress = "PRIVATE_RANGES_ONLY"
        network_interfaces {
          network    = var.network_name
          subnetwork = var.subnet_name
        }
      }

      containers {
        image   = var.app_release.migration_image
        command = ["sh", "-c"]
        args    = ["node src/migrate.ts migrate && node src/migrate.ts seed"]
        env {
          name  = "CLOUD_SQL_INSTANCE"
          value = local.prisma_connection
        }
        env {
          name = "DATABASE_URL"
          value_source {
            secret_key_ref {
              secret  = google_secret_manager_secret_iam_member.migration_database[0].secret_id
              version = var.app_release.prisma_migration_secret_version
            }
          }
        }
      }
    }
  }

  depends_on = [google_secret_manager_secret_iam_member.migration_database, google_project_iam_member.app_cloudsql_client["migration"]]
}

# An internal, staging-only caller. It has no database secret access.
resource "google_service_account" "smoke" {
  account_id   = "stage-app-smoke"
  display_name = "Principle staging candidate smoke"
}

resource "google_cloud_run_v2_service_iam_member" "smoke_invoker" {
  count = 1

  location = local.region
  name     = google_cloud_run_v2_service.app[0].name
  role     = "roles/run.invoker"
  member   = "serviceAccount:${google_service_account.smoke.email}"
}

resource "google_cloud_run_v2_job" "smoke" {
  count = 1

  name                = "principle-staging-app-smoke"
  location            = local.region
  client              = "gcloud"
  client_version      = local.observed.smoke_gcloud_version
  deletion_protection = true

  template {
    task_count  = 1
    parallelism = 1
    template {
      service_account = google_service_account.smoke.email
      max_retries     = 0
      timeout         = "120s"

      vpc_access {
        egress = "ALL_TRAFFIC"
        network_interfaces {
          network    = var.network_name
          subnetwork = var.subnet_name
        }
      }

      containers {
        image   = var.app_release.image
        command = ["node"]
        args    = ["src/staging-smoke.mjs"]
      }
    }
  }

  lifecycle {
    ignore_changes = [template[0].template[0].containers[0].image]
  }

  depends_on = [google_cloud_run_v2_service_iam_member.smoke_invoker]
}
