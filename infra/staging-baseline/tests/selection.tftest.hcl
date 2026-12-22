mock_provider "google" {}

run "nothing_by_default" {
  command = plan

  assert {
    condition     = length(google_cloud_run_v2_job.baseline) == 0
    error_message = "No job is enabled by default."
  }
}

run "source_ids_only" {
  command = plan

  variables {
    jobs = {
      "source-ids" = {
        image            = "us-central1-docker.pkg.dev/principle-staging-202611/staging-app-images/staging-baseline@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
        approval_version = "1"
        logins_version   = "2"
      }
    }
  }

  assert {
    condition     = toset(keys(google_cloud_run_v2_job.baseline)) == toset(["source-ids"])
    error_message = "Collecting source-ids must leave all other jobs absent."
  }
}

run "restore_ids_only" {
  command = plan

  variables {
    jobs = {
      "restore-ids" = {
        image            = "us-central1-docker.pkg.dev/principle-staging-202611/staging-app-images/staging-baseline@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
        approval_version = "1"
        logins_version   = "2"
      }
    }
  }

  assert {
    condition     = toset(keys(google_cloud_run_v2_job.baseline)) == toset(["restore-ids"])
    error_message = "Collecting restore-ids must leave all other jobs absent."
  }
}

run "capture_without_compare" {
  command = plan

  variables {
    jobs = {
      capture = {
        image            = "us-central1-docker.pkg.dev/principle-staging-202611/staging-app-images/staging-baseline@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
        approval_version = "1"
        logins_version   = "2"
      }
    }
  }

  assert {
    condition     = toset(keys(google_cloud_run_v2_job.baseline)) == toset(["capture"])
    error_message = "A capture-only plan must create only the capture job."
  }
}

run "explicit_capture_retirement" {
  command = plan

  variables {
    jobs = {
      capture = {
        image            = "us-central1-docker.pkg.dev/principle-staging-202611/staging-app-images/staging-baseline@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
        approval_version = "1"
        logins_version   = "2"
        allow_deletion   = true
      }
    }
  }

  assert {
    condition     = !google_cloud_run_v2_job.baseline["capture"].deletion_protection
    error_message = "Retiring capture requires a separate plan that releases its protection."
  }
}

run "compare_without_capture" {
  command = plan

  variables {
    jobs = {
      compare = {
        image            = "us-central1-docker.pkg.dev/principle-staging-202611/staging-app-images/staging-baseline@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
        approval_version = "1"
        logins_version   = "2"
      }
    }
  }

  assert {
    condition     = toset(keys(google_cloud_run_v2_job.baseline)) == toset(["compare"])
    error_message = "A compare-only plan must create only the compare job."
  }
}

run "rejects_unknown_mode" {
  command = plan

  variables {
    jobs = {
      backup = {
        image            = "us-central1-docker.pkg.dev/principle-staging-202611/staging-app-images/staging-baseline@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
        approval_version = "1"
        logins_version   = "2"
      }
    }
  }

  expect_failures = [var.jobs]
}

run "rejects_mutable_tag" {
  command = plan

  variables {
    jobs = {
      capture = {
        image            = "us-central1-docker.pkg.dev/principle-staging-202611/staging-app-images/staging-baseline:latest"
        approval_version = "1"
        logins_version   = "2"
      }
    }
  }

  expect_failures = [var.jobs]
}

run "rejects_another_image" {
  command = plan

  variables {
    jobs = {
      compare = {
        image            = "us-central1-docker.pkg.dev/principle-staging-202611/staging-app-images/database-tools@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
        approval_version = "1"
        logins_version   = "2"
      }
    }
  }

  expect_failures = [var.jobs]
}

run "rejects_different_digests" {
  command = plan

  variables {
    jobs = {
      capture = {
        image            = "us-central1-docker.pkg.dev/principle-staging-202611/staging-app-images/staging-baseline@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
        approval_version = "1"
        logins_version   = "2"
      }
      compare = {
        image            = "us-central1-docker.pkg.dev/principle-staging-202611/staging-app-images/staging-baseline@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaab"
        approval_version = "1"
        logins_version   = "2"
      }
    }
  }

  expect_failures = [var.jobs]
}

run "rejects_approval_alias" {
  command = plan

  variables {
    jobs = {
      capture = {
        image            = "us-central1-docker.pkg.dev/principle-staging-202611/staging-app-images/staging-baseline@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
        approval_version = "latest"
        logins_version   = "2"
      }
    }
  }

  expect_failures = [var.jobs]
}

run "rejects_invalid_login_version" {
  command = plan

  variables {
    jobs = {
      compare = {
        image            = "us-central1-docker.pkg.dev/principle-staging-202611/staging-app-images/staging-baseline@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
        approval_version = "1"
        logins_version   = "0"
      }
    }
  }

  expect_failures = [var.jobs]
}
