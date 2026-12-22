# State adoption only. Review both IDs against all staging states before writing.
import {
  to = google_compute_region_network_endpoint_group.app
  id = "projects/${local.project}/regions/us-central1/networkEndpointGroups/principle-staging-app-neg"
}

import {
  to = google_cloud_run_v2_service_iam_member.app_iap_invoker
  id = "projects/${local.project}/locations/us-central1/services/${local.app} roles/run.invoker ${local.iap_agent}"
}
