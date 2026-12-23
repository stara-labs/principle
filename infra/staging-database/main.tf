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
    prefix = "cloud-sql/prisma"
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

# A fresh cluster avoids inheriting login roles from the pre-Prisma instance.
resource "google_sql_database_instance" "prisma" {
  project             = local.project
  name                = "principle-staging-prisma"
  region              = local.region
  database_version    = "POSTGRES_17"
  deletion_protection = true

  settings {
    edition                     = "ENTERPRISE"
    tier                        = "db-custom-1-3840"
    availability_type           = "ZONAL"
    disk_size                   = 10
    disk_type                   = "PD_SSD"
    disk_autoresize             = true
    deletion_protection_enabled = true
    data_api_access             = "DISALLOW_DATA_API"

    ip_configuration {
      ipv4_enabled    = false
      private_network = "projects/${local.project}/global/networks/principle-staging-app"
      ssl_mode        = "ENCRYPTED_ONLY"
    }

    # Disposable synthetic staging only. No recovery from this target is assumed.
    backup_configuration {
      enabled                        = false
      point_in_time_recovery_enabled = false
    }
  }
}

resource "google_sql_database" "prisma" {
  project         = local.project
  name            = "principle_staging"
  instance        = google_sql_database_instance.prisma.name
  deletion_policy = "PREVENT"
}
