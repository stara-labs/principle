mock_provider "google" {
  mock_resource "google_service_account" {
    defaults = { name = "projects/principle-staging-202611/serviceAccounts/test@example.test" }
  }
}
run "bootstrap" {
  command = plan
  assert {
    condition     = length(google_cloud_run_v2_service.admin) == 0
    error_message = "Bootstrap must omit the service."
  }
  assert {
    condition     = length(google_secret_manager_secret_iam_member.config) == 0
    error_message = "Bootstrap must omit config access."
  }
  assert {
    condition     = length(google_iap_web_backend_service_iam_member.reviewer) == 0
    error_message = "Bootstrap must omit reviewers."
  }
  assert {
    condition     = length(google_project_iam_member.sql) == 0
    error_message = "Bootstrap must omit the database grant."
  }
}
run "protected" {
  command = plan
  variables {
    enable_release_identity = true
    release = {
      image   = "us-central1-docker.pkg.dev/principle-staging-202611/staging-admin-images/admin@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
      version = "1"
    }
    operators = ["user:example@stara.co"]
  }
  assert {
    condition     = google_project_iam_member.sql[0].role == "roles/cloudsql.client"
    error_message = "Limit the operator runtime to the connector role."
  }
  assert {
    condition     = google_project_iam_member.sql[0].condition[0].expression == "resource.name == 'projects/principle-staging-202611/instances/principle-staging-prisma'"
    error_message = "Scope the connector to the replacement instance only."
  }
  assert {
    condition     = google_cloud_run_v2_service.admin[0].default_uri_disabled
    error_message = "Disable the default URL."
  }
  assert {
    condition     = google_cloud_run_v2_service.admin[0].ingress == "INGRESS_TRAFFIC_INTERNAL_LOAD_BALANCER"
    error_message = "Require load balancer ingress."
  }
  assert {
    condition     = google_compute_backend_service.edge.iap[0].enabled
    error_message = "Enable IAP."
  }
  assert {
    condition     = google_cloud_run_v2_service_iam_member.iap_invoker[0].member == "serviceAccount:service-819610010044@gcp-sa-iap.iam.gserviceaccount.com"
    error_message = "Bind only the designated IAP invoker."
  }
  assert {
    condition     = length(google_iap_web_backend_service_iam_member.reviewer) == 1
    error_message = "Require one reviewer."
  }
  assert {
    condition     = google_cloud_run_v2_service.admin[0].template[0].vpc_access[0].egress == "PRIVATE_RANGES_ONLY"
    error_message = "Require private egress."
  }
  assert {
    condition     = google_cloud_run_v2_service.admin[0].template[0].volumes[0].secret[0].items[0].version == "1"
    error_message = "Pin the exact config version."
  }
}
run "reject_production_image" {
  command = plan
  variables {
    release   = { image = "us-central1-docker.pkg.dev/production/staging-admin-images/admin@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", version = "1" }
    operators = ["user:example@stara.co"]
  }
  expect_failures = [var.release]
}
run "reject_public_access" {
  command = plan
  variables {
    release   = { image = "us-central1-docker.pkg.dev/principle-staging-202611/staging-admin-images/admin@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", version = "1" }
    operators = ["allUsers"]
  }
  expect_failures = [var.operators]
}
