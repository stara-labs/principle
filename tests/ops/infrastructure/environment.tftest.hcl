variables {
  environment = "staging"
  root        = "application"
  destination = {
    project = "principle-staging-202611"
    bucket  = "principle-staging-202611-app-tofu-state"
    prefix  = "cloud-run/app"
  }
}

run "keep_the_application_state" {
  command = plan
  assert {
    condition     = output.destination == var.destination
    error_message = "Keep the entire staging application destination unchanged."
  }
}

run "keep_the_network_state" {
  command = plan
  variables {
    root = "network"
    destination = {
      project = "principle-staging-202611"
      bucket  = "principle-staging-202611-app-tofu-state"
      prefix  = "network/bootstrap"
    }
  }
  assert {
    condition     = output.destination == var.destination
    error_message = "Keep the staging network destination unchanged."
  }
}

run "keep_the_operator_state" {
  command = plan
  variables {
    root = "operator"
    destination = {
      project = "principle-staging-202611"
      bucket  = "principle-staging-202611-app-tofu-state"
      prefix  = "cloud-run/operator"
    }
  }
  assert {
    condition     = output.destination == var.destination
    error_message = "Keep the staging operator destination unchanged."
  }
}

run "keep_the_address_state" {
  command = plan
  variables {
    root = "address"
    destination = {
      project = "principle-staging-202611"
      bucket  = "principle-staging-202611-tofu-state"
      prefix  = "staging-edge-ip"
    }
  }
  assert {
    condition     = output.destination == var.destination
    error_message = "Keep the staging address destination unchanged."
  }
}

run "keep_the_edge_state" {
  command = plan
  variables {
    root = "edge"
    destination = {
      project = "principle-staging-202611"
      bucket  = "principle-staging-202611-tofu-state"
      prefix  = "staging-edge"
    }
  }
  assert {
    condition     = output.destination == var.destination
    error_message = "Keep the staging edge destination unchanged."
  }
}

run "keep_production_inactive" {
  command = plan
  variables {
    environment = "production"
    destination = null
  }
  assert {
    condition     = output.destination == null
    error_message = "Production must have no project or state location."
  }
}

run "reject_staging_state_in_production" {
  command = plan
  variables {
    environment = "production"
  }
  expect_failures = [output.destination]
}

run "reject_a_different_project_in_staging" {
  command = plan
  variables {
    destination = {
      project = "other-project"
      bucket  = "principle-staging-202611-app-tofu-state"
      prefix  = "cloud-run/app"
    }
  }
  expect_failures = [output.destination]
}

run "reject_the_edge_bucket_for_the_application" {
  command = plan
  variables {
    destination = {
      project = "principle-staging-202611"
      bucket  = "principle-staging-202611-tofu-state"
      prefix  = "cloud-run/app"
    }
  }
  expect_failures = [output.destination]
}

run "reject_application_state_in_the_operator_root" {
  command = plan
  variables {
    root = "operator"
  }
  expect_failures = [output.destination]
}

run "reject_missing_staging_state" {
  command = plan
  variables {
    destination = null
  }
  expect_failures = [output.destination]
}

run "reject_the_marker_root" {
  command = plan
  variables {
    environment = "production"
    root        = "marker"
    destination = null
  }
  expect_failures = [output.destination]
}

run "reject_unsupported_environments" {
  command = plan
  variables {
    environment = "development"
    destination = null
  }
  expect_failures = [var.environment]
}
