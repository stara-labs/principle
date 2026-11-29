# Staging bootstrap

This stack provisions only an authenticated Cloud Run service for the synthetic
merged-commit marker. The service scales to zero. It has no database, users,
partner materials or production access.

The initial administrator seed is limited to the new project, backend bucket,
image repository and federated identities. The private state bucket is versioned.
GitHub Actions on main builds the marker, invokes the separate infrastructure
workflow when its reviewed inputs change, and deploys that exact image digest.
Neither infrastructure plans nor their raw output are public CI artifacts. PR
jobs validate the configuration and container without cloud credentials.

The deploy workflow verifies the serving endpoint with a short-lived identity
token and records the exact commit, image digest, and Cloud Run revision. This is
deployment evidence for the bootstrap, not application or production evidence.
