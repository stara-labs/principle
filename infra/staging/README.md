# Staging bootstrap marker

This root describes the existing authenticated Cloud Run service that serves the
synthetic merged-commit marker. It has no database, users, partner materials or
production access. Credential-free PR jobs still validate the configuration and
container. Do not apply this root to refresh the retiring marker.

## Retire the marker release path

1. Merge the address-only workflow change in a controlled staging window.
   Keep the main-push caller and reusable workflow paths unchanged for their
   existing federation bindings. The remaining job is limited to the reviewed
   reserved-address plan. The edge/IAP workflow stays separate and unchanged.
2. Verify no pre-change marker publish, deploy, or infrastructure runs are
   queued or in progress. Do not re-run those historical workflows. Review the
   precise IAM change against fresh policy versions. Remove the legacy
   project-wide Cloud Run grants and temporary marker-only and operation-reader
   grants from the two old CI identities. Do not remove the address identity's
   address role or federation, IAP's invocation grant, or the marker runtime
   identity. Disabling a workflow or federation alone does not establish that
   an already issued credential has lost effective access.
3. Confirm effective Cloud Run write denial before bootstrapping app workloads.
   An immediate policy readback is not proof of propagation. Confirm the
   existing marker revision still serves on the protected hostname and that
   anonymous access fails. Do not redeploy it to test retirement.
4. Follow [the app release sequence](../staging-app/README.md). Delete the marker
   only in a separate cleanup after the app is verified on the protected
   hostname. Do not route back to the marker after cutover. The original
   OpenTofu state bucket also holds the edge and address states; do not delete
   it as part of marker cleanup.

This workflow change does not itself remove IAM grants, delete the marker, or
change the staging hostname.
