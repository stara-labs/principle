# Reject a missing or unsafe live target before planning adoption.
data "google_compute_region_network_endpoint_group" "app" {
  name   = "principle-staging-app-neg"
  region = "us-central1"

  lifecycle {
    postcondition {
      condition = self.network_endpoint_type == "SERVERLESS" && try(
        one(self.cloud_run).service == local.app &&
        one(self.cloud_run).tag == "" &&
        one(self.cloud_run).url_mask == "",
        false
      )
      error_message = "Expected the staging app without a revision tag or URL mask."
    }
  }
}

data "google_cloud_run_v2_service_iam_policy" "app" {
  name     = local.app
  location = "us-central1"

  lifecycle {
    postcondition {
      condition = anytrue([
        for grant in jsondecode(self.policy_data).bindings :
        grant.role == "roles/run.invoker" && !can(grant.condition) &&
        contains(grant.members, local.iap_agent)
      ])
      error_message = "The existing staging IAP service agent must be an unconditional app invoker."
    }
    postcondition {
      condition = alltrue([
        for grant in jsondecode(self.policy_data).bindings :
        !contains(grant.members, "allUsers") && !contains(grant.members, "allAuthenticatedUsers")
      ])
      error_message = "The staging app must not grant public access."
    }
  }
}

# Adopt only the verified endpoint and a single member, never the whole policy.
resource "google_compute_region_network_endpoint_group" "app" {
  name                  = data.google_compute_region_network_endpoint_group.app.name
  region                = "us-central1"
  network_endpoint_type = "SERVERLESS"
  cloud_run {
    service = local.app
  }
  lifecycle {
    prevent_destroy = true
  }
}

resource "google_cloud_run_v2_service_iam_member" "app_iap_invoker" {
  project  = local.project
  location = "us-central1"
  name     = data.google_cloud_run_v2_service_iam_policy.app.name
  role     = "roles/run.invoker"
  member   = local.iap_agent

  lifecycle {
    prevent_destroy = true
  }
}
