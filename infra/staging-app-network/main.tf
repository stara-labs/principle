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
    prefix = "network/bootstrap"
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

# This root does not provision a database, a Cloud Run workload, or IAM.
resource "google_project_service" "app_apis" {
  for_each = toset(["sqladmin.googleapis.com", "secretmanager.googleapis.com"])

  project            = local.project
  service            = each.key
  disable_on_destroy = false
}

resource "google_compute_network" "app" {
  name                    = "principle-staging-app"
  auto_create_subnetworks = false
  routing_mode            = "REGIONAL"
}

resource "google_compute_subnetwork" "app" {
  name                     = "principle-staging-app-central"
  region                   = local.region
  network                  = google_compute_network.app.id
  ip_cidr_range            = "10.73.0.0/24"
  private_ip_google_access = true
}

resource "google_compute_global_address" "private_services" {
  name          = "principle-staging-app-private-services"
  purpose       = "VPC_PEERING"
  address_type  = "INTERNAL"
  address       = "10.73.16.0"
  prefix_length = 20
  network       = google_compute_network.app.id
}

resource "google_service_networking_connection" "app" {
  network                 = google_compute_network.app.id
  service                 = "servicenetworking.googleapis.com"
  reserved_peering_ranges = [google_compute_global_address.private_services.name]
}
