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
  # Never infer the Prisma target from the pre-cutover customer workload.
  prisma_instance = "principle-staging-prisma"
}

provider "google" {
  project = local.project
  region  = local.region
}

variable "app_release" {
  description = "Null for database bootstrap; otherwise a reviewed app image and database credential versions."
  type = object({
    # Leave unset for a new service. Existing releases supply verified metadata.
    observed_release = optional(object({
      revision                 = string
      service_gcloud_version   = string
      migration_gcloud_version = string
      smoke_gcloud_version     = string
    }))
    migration_image                 = string
    image                           = string
    runtime_db_secret_version       = string
    prisma_migration_secret_version = string
    runtime_transition              = optional(string, "original")
    prisma_runtime_secret_version   = optional(string)
  })
  default = null

  validation {
    condition = var.app_release == null ? true : (
      can(regex("^us-central1-docker\\.pkg\\.dev/principle-staging-202611/staging-app-images/app@sha256:[0-9a-f]{64}$", var.app_release.image)) &&
      can(regex("^us-central1-docker\\.pkg\\.dev/principle-staging-202611/staging-app-images/database-tools@sha256:[0-9a-f]{64}$", var.app_release.migration_image)) &&
      can(regex("^[1-9][0-9]*$", var.app_release.runtime_db_secret_version)) &&
      can(regex("^[1-9][0-9]*$", var.app_release.prisma_migration_secret_version))
    )
    error_message = "Use dedicated staging app and database-tools digests and two numeric database secret version references."
  }

  # Access changes precede the atomic image, instance and secret update.
  # Existing workload metadata is mandatory throughout the transition.
  validation {
    condition = var.app_release == null ? true : (
      contains(["original", "disconnected", "stopped", "bound", "prisma"], var.app_release.runtime_transition) &&
      (var.app_release.runtime_transition == "original" || var.app_release.observed_release != null)
    )
    error_message = "Use a reviewed runtime transition with observed workload metadata."
  }

  validation {
    condition = contains(["bound", "prisma"], try(var.app_release.runtime_transition, "bootstrap")) ? (
      can(regex("^[1-9][0-9]*$", var.app_release.prisma_runtime_secret_version))
    ) : try(var.app_release.prisma_runtime_secret_version, null) == null
    error_message = "Supply a numeric replacement secret version only for bound or prisma."
  }

  validation {
    condition = try(var.app_release.observed_release, null) == null ? true : (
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
  # Keep release metadata visible in plans for the bootstrapped workloads.
  observed       = try(var.app_release.observed_release, null)
  release_client = local.observed == null ? null : "gcloud"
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

variable "release_original_protection" {
  type        = bool
  default     = false
  nullable    = false
  description = "Separate owner approval to release only the stopped source protections, after the verified Prisma switch."
}

resource "google_sql_database_instance" "app" {
  name                = "principle-staging-app"
  region              = local.region
  database_version    = "POSTGRES_17"
  deletion_protection = !var.release_original_protection

  lifecycle {
    precondition {
      condition     = !var.release_original_protection || local.runtime_phase == "prisma"
      error_message = "The original instance can be unprotected only after a verified Prisma transition."
    }
  }

  settings {
    edition                     = "ENTERPRISE"
    tier                        = "db-custom-1-3840"
    activation_policy           = local.original_stopped ? "NEVER" : "ALWAYS"
    disk_autoresize             = true
    deletion_protection_enabled = !var.release_original_protection
    ip_configuration {
      ipv4_enabled    = false
      private_network = "projects/${local.project}/global/networks/${var.network_name}"
      ssl_mode        = "ENCRYPTED_ONLY"
    }
  }
}

resource "google_sql_database" "app" {
  name     = "principle_staging"
  instance = google_sql_database_instance.app.name
}

resource "google_cloud_run_v2_service" "app" {
  count = var.app_release == null ? 0 : 1

  name                = "principle-staging-app"
  location            = local.region
  ingress             = "INGRESS_TRAFFIC_INTERNAL_LOAD_BALANCER"
  client              = local.release_client
  client_version      = try(local.observed.service_gcloud_version, null)
  deletion_protection = true

  template {
    revision        = try(local.observed.revision, null)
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
        value = local.runtime_target.instance
      }
      env {
        name = "DATABASE_URL"
        value_source {
          secret_key_ref {
            secret  = local.runtime_target.secret
            version = local.runtime_target.version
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
    google_sql_database.app,
    google_secret_manager_secret_iam_member.runtime_database,
    google_secret_manager_secret_iam_member.prisma_runtime,
    google_project_iam_member.app_cloudsql_client
  ]
}

resource "google_cloud_run_v2_job" "migration" {
  count = var.app_release == null ? 0 : 1

  name                = "principle-staging-app-migration"
  location            = local.region
  client              = local.release_client
  client_version      = try(local.observed.migration_gcloud_version, null)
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
          value = "${local.project}:${local.region}:${local.prisma_instance}"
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
  count = var.app_release == null ? 0 : 1

  location = local.region
  name     = google_cloud_run_v2_service.app[0].name
  role     = "roles/run.invoker"
  member   = "serviceAccount:${google_service_account.smoke.email}"
}

resource "google_cloud_run_v2_job" "smoke" {
  count = var.app_release == null ? 0 : 1

  name                = "principle-staging-app-smoke"
  location            = local.region
  client              = local.release_client
  client_version      = try(local.observed.smoke_gcloud_version, null)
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
