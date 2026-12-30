# A dedicated pool prevents another provider from minting a matching subject.
variable "enable_release_identity" {
  type    = bool
  default = false
}
locals {
  release_subject = "repo:stara-labs@293455507/principle@1476797727:environment:staging-admin-auto"
  federated       = var.enable_release_identity && var.release != null ? 1 : 0
}
resource "google_iam_workload_identity_pool" "admin" {
  count                     = local.federated
  workload_identity_pool_id = "github-staging-admin"
}
resource "google_iam_workload_identity_pool_provider" "admin" {
  count                              = local.federated
  workload_identity_pool_id          = google_iam_workload_identity_pool.admin[0].workload_identity_pool_id
  workload_identity_pool_provider_id = "principle-admin"
  oidc { issuer_uri = "https://token.actions.githubusercontent.com" }
  attribute_mapping = {
    "google.subject" = "assertion.sub"
  }
  attribute_condition = join(" && ", [
    "assertion.repository_id == '1476797727'",
    "assertion.repository_owner_id == '293455507'",
    "assertion.sub == '${local.release_subject}'",
    "assertion.environment == 'staging-admin-auto'",
    "assertion.ref == 'refs/heads/main'",
    "assertion.event_name == 'push'",
    "assertion.workflow_ref == 'stara-labs/principle/.github/workflows/staging-admin.yml@refs/heads/main'"
  ])
}
resource "google_service_account_iam_member" "federation" {
  count              = local.federated
  service_account_id = google_service_account.release.name
  role               = "roles/iam.workloadIdentityUser"
  member             = "principal://iam.googleapis.com/projects/819610010044/locations/global/workloadIdentityPools/github-staging-admin/subject/${local.release_subject}"
  depends_on         = [google_iam_workload_identity_pool_provider.admin]
}
