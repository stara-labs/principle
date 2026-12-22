mock_provider "google" {}

variables {
  jobs = {
    source-ids = {
      image            = "us-central1-docker.pkg.dev/principle-staging-202611/staging-app-images/staging-baseline@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
      approval_version = "7"
      logins_version   = "8"
    }
    capture = {
      image            = "us-central1-docker.pkg.dev/principle-staging-202611/staging-app-images/staging-baseline@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
      approval_version = "11"
      logins_version   = "12"
    }
    restore-ids = {
      image            = "us-central1-docker.pkg.dev/principle-staging-202611/staging-app-images/staging-baseline@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
      approval_version = "17"
      logins_version   = "18"
    }
    compare = {
      image            = "us-central1-docker.pkg.dev/principle-staging-202611/staging-app-images/staging-baseline@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
      approval_version = "23"
      logins_version   = "24"
    }
  }
}

run "separate_staging_identities" {
  command = plan

  assert {
    condition     = toset(keys(google_cloud_run_v2_job.baseline)) == toset(["source-ids", "capture", "restore-ids", "compare"])
    error_message = "Each selected mode must plan a distinct job."
  }

  assert {
    condition = alltrue([
      for job in google_cloud_run_v2_job.baseline :
      [job.project, job.location] == ["principle-staging-202611", "us-central1"]
    ])
    error_message = "All jobs belong in the staging project and region."
  }

  assert {
    condition = alltrue([
      for mode, job in google_cloud_run_v2_job.baseline :
      job.name == "principle-staging-baseline-${mode}"
    ])
    error_message = "The image derives the mode from the exact Cloud Run job name."
  }

  assert {
    condition = alltrue([
      for mode, job in google_cloud_run_v2_job.baseline :
      job.template[0].template[0].service_account == "stage-baseline-${mode}@principle-staging-202611.iam.gserviceaccount.com"
    ])
    error_message = "Each mode requires its own service identity."
  }
}

run "valid_workload_names" {
  command = plan

  assert {
    condition = alltrue([
      for job in google_cloud_run_v2_job.baseline :
      can(regex("^[a-z][a-z0-9-]{0,47}[a-z0-9]$", job.name))
    ])
    error_message = "Cloud Run job names must fit the 49-character limit."
  }

  assert {
    condition = alltrue([
      for job in google_cloud_run_v2_job.baseline :
      can(regex("^[a-z][a-z0-9-]{4,28}[a-z0-9]@", job.template[0].template[0].service_account))
    ])
    error_message = "Service account IDs must contain 6 to 30 valid characters."
  }
}

run "protects_active_jobs_from_deletion" {
  command = plan

  assert {
    condition     = alltrue([for job in google_cloud_run_v2_job.baseline : job.deletion_protection])
    error_message = "Omitting an active mode must not silently retire a job."
  }
}

run "private_network" {
  command = plan

  assert {
    condition = alltrue([
      for job in google_cloud_run_v2_job.baseline :
      job.template[0].template[0].vpc_access[0].egress == "PRIVATE_RANGES_ONLY"
    ])
    error_message = "Route only private ranges through the staging VPC."
  }

  assert {
    condition = alltrue([
      for job in google_cloud_run_v2_job.baseline :
      [for nic in job.template[0].template[0].vpc_access[0].network_interfaces :
        [nic.network, nic.subnetwork]
      ] == [["principle-staging-app", "principle-staging-app-central"]]
    ])
    error_message = "Use one direct interface on the existing staging subnet."
  }
}

run "bounded_manual_execution" {
  command = plan

  assert {
    condition = alltrue([
      for job in google_cloud_run_v2_job.baseline :
      job.start_execution_token == null && job.run_execution_token == null
    ])
    error_message = "Creating a job must never start an execution."
  }

  assert {
    condition     = alltrue([for job in google_cloud_run_v2_job.baseline : job.template[0].task_count == 1])
    error_message = "Each approved execution runs a single task."
  }

  assert {
    condition     = alltrue([for job in google_cloud_run_v2_job.baseline : job.template[0].parallelism == 1])
    error_message = "Parallel tasks must be disabled."
  }

  assert {
    condition     = alltrue([for job in google_cloud_run_v2_job.baseline : job.template[0].template[0].max_retries == 0])
    error_message = "No automatic retries after a failed check."
  }

  assert {
    condition     = alltrue([for job in google_cloud_run_v2_job.baseline : job.template[0].template[0].timeout == "600s"])
    error_message = "Bound the task to ten minutes."
  }

  assert {
    condition = alltrue([
      for job in google_cloud_run_v2_job.baseline :
      job.template[0].template[0].containers[0].resources[0].limits == tomap({ cpu = "1", memory = "1Gi" })
    ])
    error_message = "Limit each task to one CPU and one GiB."
  }
}

run "reviewed_image_only" {
  command = plan

  assert {
    condition = alltrue([
      for mode, job in google_cloud_run_v2_job.baseline :
      [for container in job.template[0].template[0].containers : container.image] == [var.jobs[mode].image]
    ])
    error_message = "The pinned image must be the only container."
  }

  assert {
    condition = alltrue([
      for job in google_cloud_run_v2_job.baseline :
      job.template[0].template[0].containers[0].command == null && job.template[0].template[0].containers[0].args == null
    ])
    error_message = "Run the packaged entry point without command or argument overrides."
  }

  assert {
    condition     = alltrue([for job in google_cloud_run_v2_job.baseline : length(job.template[0].template[0].containers[0].env) == 0])
    error_message = "No operator-supplied environment variables may reach the job."
  }
}

run "mode_specific_inputs" {
  command = plan

  assert {
    condition = alltrue([
      for job in google_cloud_run_v2_job.baseline :
      [for mount in job.template[0].template[0].containers[0].volume_mounts :
        [mount.name, mount.mount_path]
      ] == [["approval", "/var/run/check"], ["logins", "/var/run/logins"]]
    ])
    error_message = "Mount only the two input directories expected by the checker."
  }

  assert {
    condition = alltrue([
      for mode, job in google_cloud_run_v2_job.baseline :
      [for volume in job.template[0].template[0].volumes :
        [volume.name, volume.secret[0].secret]
        ] == [
        ["approval", "staging-baseline-${mode}-approval"],
        ["logins", "staging-baseline-${mode}-logins"]
      ]
    ])
    error_message = "Each mode needs its own two secrets."
  }

  assert {
    condition = alltrue([
      for mode, job in google_cloud_run_v2_job.baseline :
      [for item in job.template[0].template[0].volumes[0].secret[0].items :
        [item.path, item.version]
      ] == [["approval.json", var.jobs[mode].approval_version]]
    ])
    error_message = "Each approval file must select its reviewed version."
  }

  assert {
    condition = alltrue([
      for mode, job in google_cloud_run_v2_job.baseline :
      [for item in job.template[0].template[0].volumes[1].secret[0].items :
        [item.path, item.version]
      ] == [["passwords", var.jobs[mode].logins_version]]
    ])
    error_message = "Each password file must select its reviewed version."
  }
}
