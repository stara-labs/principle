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
    prefix = "staging-edge-ip"
  }
}

provider "google" {
  project = "principle-staging-202611"
}

resource "google_compute_global_address" "staging" {
  project      = "principle-staging-202611"
  name         = "principle-staging-edge"
  address_type = "EXTERNAL"
  ip_version   = "IPV4"

  lifecycle {
    prevent_destroy = true
  }
}

output "staging_a_record" {
  value = google_compute_global_address.staging.address
}
