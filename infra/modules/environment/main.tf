terraform {
  required_version = "= 1.13.10"
}

# Each future root fixes these two inputs in reviewed source.
variable "environment" {
  type     = string
  nullable = false

  validation {
    condition     = contains(["staging", "production"], var.environment)
    error_message = "Unknown environment."
  }
}

variable "root" {
  type     = string
  nullable = false
}

variable "destination" {
  description = "Proposed project and GCS state location. Production has no destination."
  type = object({
    project = string
    bucket  = string
    prefix  = string
  })
}

locals {
  staging_project = "principle-staging-202611"
  edge_bucket     = "${local.staging_project}-tofu-state"
  app_bucket      = "${local.staging_project}-app-tofu-state"

  staging_state = {
    address     = { bucket = local.edge_bucket, prefix = "staging-edge-ip" }
    edge        = { bucket = local.edge_bucket, prefix = "staging-edge" }
    network     = { bucket = local.app_bucket, prefix = "network/bootstrap" }
    application = { bucket = local.app_bucket, prefix = "cloud-run/app" }
    operator    = { bucket = local.app_bucket, prefix = "cloud-run/operator" }
  }

  selected = lookup(local.staging_state, var.root, null)
  expected = var.environment == "staging" && local.selected != null ? {
    project = local.staging_project
    bucket  = local.selected.bucket
    prefix  = local.selected.prefix
  } : null
}

output "destination" {
  value = local.expected

  precondition {
    condition     = local.selected != null
    error_message = "Select a supported infrastructure root."
  }

  precondition {
    condition     = var.environment != "production" || var.destination == null
    error_message = "Production is inactive. Do not supply a cloud destination."
  }

  precondition {
    condition     = var.environment != "staging" || var.destination == local.expected
    error_message = "The project, state bucket and prefix must match the selected staging root."
  }
}
