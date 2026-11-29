# Bootstrap check

This temporary fixture validates the repository's merge gate before application code
exists. Run `bash scripts/ci/verify-bootstrap.sh` from the repository root. A matching
fixture passes. A mismatched fixture fails. The result is not evidence of an app
build, application test suite, or deployment.
