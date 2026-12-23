mock_provider "google" {}

run "instance_is_in_the_staging_project" {
  command = plan
  assert {
    condition     = google_sql_database_instance.prisma.project == "principle-staging-202611"
    error_message = "The instance must stay in the staging project."
  }
}

run "instance_is_distinct_from_the_serving_cluster" {
  command = plan
  assert {
    condition     = google_sql_database_instance.prisma.name == "principle-staging-prisma"
    error_message = "Use the approved new instance, never the existing customer instance."
  }
}

run "instance_is_in_the_application_region" {
  command = plan
  assert {
    condition     = google_sql_database_instance.prisma.region == "us-central1"
    error_message = "Keep the replacement in the staging application region."
  }
}

run "postgresql_matches_the_prisma_baseline" {
  command = plan
  assert {
    condition     = google_sql_database_instance.prisma.database_version == "POSTGRES_17"
    error_message = "Use PostgreSQL 17 for the new cluster."
  }
}

run "edition_matches_staging" {
  command = plan
  assert {
    condition     = google_sql_database_instance.prisma.settings[0].edition == "ENTERPRISE"
    error_message = "Use the staging Enterprise edition."
  }
}

run "compute_matches_staging" {
  command = plan
  assert {
    condition     = google_sql_database_instance.prisma.settings[0].tier == "db-custom-1-3840"
    error_message = "Keep the approved single-vCPU staging tier."
  }
}

run "availability_matches_staging" {
  command = plan
  assert {
    condition     = google_sql_database_instance.prisma.settings[0].availability_type == "ZONAL"
    error_message = "Use a zonal staging instance."
  }
}

run "storage_starts_at_ten_gigabytes" {
  command = plan
  assert {
    condition     = google_sql_database_instance.prisma.settings[0].disk_size == 10
    error_message = "Start with the approved 10 GB disk."
  }
}

run "storage_uses_ssd" {
  command = plan
  assert {
    condition     = google_sql_database_instance.prisma.settings[0].disk_type == "PD_SSD"
    error_message = "Use SSD persistent storage."
  }
}

run "disk_can_grow" {
  command = plan
  assert {
    condition     = google_sql_database_instance.prisma.settings[0].disk_autoresize
    error_message = "Retain staging disk autoresize."
  }
}

run "private_network_is_the_existing_app_vpc" {
  command = plan
  assert {
    condition     = google_sql_database_instance.prisma.settings[0].ip_configuration[0].private_network == "projects/principle-staging-202611/global/networks/principle-staging-app"
    error_message = "The private connection must use the existing staging app VPC."
  }
}

run "public_ip_is_disabled" {
  command = plan
  assert {
    condition     = !google_sql_database_instance.prisma.settings[0].ip_configuration[0].ipv4_enabled
    error_message = "Do not assign a public IPv4 address."
  }
}

run "database_connections_require_encryption" {
  command = plan
  assert {
    condition     = google_sql_database_instance.prisma.settings[0].ip_configuration[0].ssl_mode == "ENCRYPTED_ONLY"
    error_message = "Reject unencrypted database connections."
  }
}

run "data_api_is_disabled" {
  command = plan
  assert {
    condition     = google_sql_database_instance.prisma.settings[0].data_api_access == "DISALLOW_DATA_API"
    error_message = "Keep the Cloud SQL Data API disabled."
  }
}

run "opentofu_protects_the_instance" {
  command = plan
  assert {
    condition     = google_sql_database_instance.prisma.deletion_protection
    error_message = "OpenTofu must block instance deletion."
  }
}

run "cloud_sql_protects_the_instance" {
  command = plan
  assert {
    condition     = google_sql_database_instance.prisma.settings[0].deletion_protection_enabled
    error_message = "Cloud SQL must block instance deletion outside OpenTofu as well."
  }
}

run "automatic_backups_are_off_for_disposable_staging" {
  command = plan
  assert {
    condition     = !google_sql_database_instance.prisma.settings[0].backup_configuration[0].enabled
    error_message = "The disposable target must follow the staging backup decision."
  }
}

run "point_in_time_recovery_is_off_for_disposable_staging" {
  command = plan
  assert {
    condition     = !google_sql_database_instance.prisma.settings[0].backup_configuration[0].point_in_time_recovery_enabled
    error_message = "Do not assume a staging point-in-time recovery window."
  }
}

run "database_is_in_the_staging_project" {
  command = plan
  assert {
    condition     = google_sql_database.prisma.project == "principle-staging-202611"
    error_message = "The database must stay in the staging project."
  }
}

run "database_is_on_the_replacement_instance" {
  command = plan
  assert {
    condition     = google_sql_database.prisma.instance == "principle-staging-prisma"
    error_message = "The database must belong to the fresh cluster."
  }
}

run "database_name_matches_the_bootstrap_contract" {
  command = plan
  assert {
    condition     = google_sql_database.prisma.name == "principle_staging"
    error_message = "Keep the database name expected by the staging bootstrap."
  }
}

run "opentofu_protects_the_database" {
  command = plan
  assert {
    condition     = google_sql_database.prisma.deletion_policy == "PREVENT"
    error_message = "OpenTofu must block individual database deletion."
  }
}
