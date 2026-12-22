mock_provider "google" {
  mock_data "google_compute_region_network_endpoint_group" {
    defaults = {
      network_endpoint_type = "SERVERLESS"
      cloud_run             = [{ service = "principle-staging-app", tag = "", url_mask = "" }]
      id                    = "projects/principle-staging-202611/regions/us-central1/networkEndpointGroups/principle-staging-app-neg"
    }
  }

  mock_data "google_cloud_run_v2_service_iam_policy" {
    defaults = {
      policy_data = <<-JSON
        {"bindings":[{
          "role":"roles/run.invoker",
          "members":["serviceAccount:service-819610010044@gcp-sa-iap.iam.gserviceaccount.com"]
        }]}
      JSON
    }
  }
}

variables {
  staging_iap_member = "user:example@stara.co"
}

run "only_the_app_receives_protected_traffic" {
  command = plan
  assert {
    condition     = one(google_compute_backend_service.edge.backend).group == data.google_compute_region_network_endpoint_group.app.id
    error_message = "The only backend group must be the staging app."
  }
}

run "require_iap" {
  command = plan
  assert {
    condition     = one(google_compute_backend_service.edge.iap).enabled
    error_message = "IAP must protect the staging backend."
  }
}

run "reject_marker_target" {
  command = plan
  override_data {
    target = data.google_compute_region_network_endpoint_group.app
    values = {
      network_endpoint_type = "SERVERLESS"
      cloud_run             = [{ service = "principle-staging-marker", tag = "", url_mask = "" }]
    }
  }
  expect_failures = [data.google_compute_region_network_endpoint_group.app]
}

run "reject_missing_iap_invoker" {
  command = plan
  override_data {
    target = data.google_cloud_run_v2_service_iam_policy.app
    values = { policy_data = "{\"bindings\":[]}" }
  }
  expect_failures = [data.google_cloud_run_v2_service_iam_policy.app]
}

run "reject_tagged_revision" {
  command = plan
  override_data {
    target = data.google_compute_region_network_endpoint_group.app
    values = {
      network_endpoint_type = "SERVERLESS"
      cloud_run             = [{ service = "principle-staging-app", tag = "candidate", url_mask = "" }]
    }
  }
  expect_failures = [data.google_compute_region_network_endpoint_group.app]
}

run "reject_dynamic_service" {
  command = plan
  override_data {
    target = data.google_compute_region_network_endpoint_group.app
    values = {
      network_endpoint_type = "SERVERLESS"
      cloud_run             = [{ service = "principle-staging-app", tag = "", url_mask = "<service>" }]
    }
  }
  expect_failures = [data.google_compute_region_network_endpoint_group.app]
}

run "reject_public_app_even_with_iap_invoker" {
  command = plan
  override_data {
    target = data.google_cloud_run_v2_service_iam_policy.app
    values = {
      policy_data = <<-JSON
        {"bindings":[{
          "role":"roles/run.invoker",
          "members":["serviceAccount:service-819610010044@gcp-sa-iap.iam.gserviceaccount.com", "allUsers"]
        }]}
      JSON
    }
  }
  expect_failures = [data.google_cloud_run_v2_service_iam_policy.app]
}

run "reject_conditional_invoker" {
  command = plan
  override_data {
    target = data.google_cloud_run_v2_service_iam_policy.app
    values = {
      policy_data = <<-JSON
        {"bindings":[{
          "role":"roles/run.invoker",
          "members":["serviceAccount:service-819610010044@gcp-sa-iap.iam.gserviceaccount.com"],
          "condition":{"title":"temporary","expression":"false"}
        }]}
      JSON
    }
  }
  expect_failures = [data.google_cloud_run_v2_service_iam_policy.app]
}
