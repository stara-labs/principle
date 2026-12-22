"""Exercise the actual receipt writer with an isolated Actions API substitute."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

SCRIPT = Path(__file__).resolve().parents[2] / "scripts/ci/staging-receipt.py"
REPOSITORY = "stara-labs/principle"
COMMIT = "a" * 40
DIGEST = "sha256:" + "b" * 64
REVISION = "principle-staging-app-123-2"
JOB = {"name": "candidate", "id": 987, "head_sha": COMMIT, "run_id": 123, "run_attempt": 2}
GH = """#!/bin/sh
set -eu
test "$1" = api
test "$2" = 'repos/stara-labs/principle/actions/runs/123/attempts/2/jobs?per_page=100'
printf '%s' "$PAGE"
echo 'private API diagnostic' >&2
exit "$API_EXIT"
"""


class StagingReceipt(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        root = Path(directory.name)
        self.output = root / "staging-checks/result.json"
        gh = root / "gh"
        gh.write_text(GH)
        gh.chmod(0o700)
        self.env = {
            "PATH": str(root),
            "RUNNER_TEMP": str(root),
            "GITHUB_WORKFLOW_REF": f"{REPOSITORY}/.github/workflows/staging-image-publish.yml@refs/heads/main",
            "GITHUB_REPOSITORY": REPOSITORY,
            "GITHUB_EVENT_NAME": "push",
            "GITHUB_REF": "refs/heads/main",
            "GITHUB_JOB": "candidate",
            "GITHUB_SHA": COMMIT,
            "EXPECTED_SHA": COMMIT,
            "GITHUB_RUN_ID": "123",
            "GITHUB_RUN_ATTEMPT": "2",
            "VERIFIED_REVISION": REVISION,
            "DIGEST": f"us-central1-docker.pkg.dev/principle-staging-202611/staging-app-images/app@{DIGEST}",
            "PROMOTION_OUTCOME": "success",
            "PAGE": json.dumps({"total_count": 2, "jobs": [{"name": "build"}, JOB]}),
            "API_EXIT": "0",
            "GH_TOKEN": "synthetic-test-only",
        }

    def invoke(self, **overrides):
        return subprocess.run(
            [sys.executable, SCRIPT], env={**self.env, **overrides}, text=True, capture_output=True
        )

    def require_rejection(self, **overrides):
        result = self.invoke(**overrides)
        if result.returncode != 1:
            self.fail("Expected a controlled refusal before upload")
        self.assertFalse(self.output.exists(), "A rejected run left a receipt")

    def test_verified_rerun_reports_only_the_two_machine_observations(self):
        self.invoke().check_returncode()
        self.assertEqual(json.loads(self.output.read_text()), {
            "version": 1, "repository": REPOSITORY, "mergeCommit": COMMIT,
            "environment": "staging", "service": "principle-staging-app",
            "revision": REVISION, "imageDigest": DIGEST,
            "runId": 123, "runAttempt": 2, "jobId": 987,
            "cases": [
                {"id": "private-serving-smoke", "outcome": "passed"},
                {"id": "anonymous-iap-redirects", "outcome": "passed"},
            ],
        })

    def test_wrong_release_cannot_report_success(self):
        for key, value in [
            ("GITHUB_REPOSITORY", "another/project"),
            ("GITHUB_WORKFLOW_REF", "manual.yml"),
            ("GITHUB_EVENT_NAME", "workflow_dispatch"),
            ("GITHUB_REF", "refs/heads/other"),
            ("GITHUB_JOB", "build"),
            ("EXPECTED_SHA", "c" * 40),
            ("GITHUB_RUN_ID", "0"),
            ("GITHUB_RUN_ATTEMPT", "02"),
            ("VERIFIED_REVISION", "principle-staging-app-123-1"),
            ("VERIFIED_REVISION", ""),
            ("DIGEST", f"another/image@{DIGEST}"),
            ("PROMOTION_OUTCOME", "failure"),
            ("PROMOTION_OUTCOME", "skipped"),
        ]:
            with self.subTest(field=key, value=value):
                self.require_rejection(**{key: value})

    def test_job_lookup_requires_unique_complete_attempt(self):
        for label, page in {
            "missing": {"total_count": 0, "jobs": []},
            "truncated": {"total_count": 2, "jobs": [JOB]},
            "ambiguous": {"total_count": 2, "jobs": [JOB, JOB]},
        }.items():
            with self.subTest(label=label):
                self.require_rejection(PAGE=json.dumps(page))

    def test_job_identity_must_match(self):
        for key, value in [
            ("run_id", 456), ("run_attempt", 1), ("head_sha", "c" * 40),
            ("id", 0), ("id", True), ("id", 2**53),
        ]:
            with self.subTest(field=key, value=value):
                job = {**JOB, key: value}
                self.require_rejection(PAGE=json.dumps({"total_count": 1, "jobs": [job]}))

    def test_api_failure_keeps_diagnostics_private(self):
        result = self.invoke(API_EXIT="1")
        self.assertEqual(
            result.stdout + result.stderr,
            "Staging receipt unavailable. Check the serving revision before any retry.\n",
        )

    def test_existing_evidence_is_never_replaced(self):
        self.output.parent.mkdir()
        self.output.write_text("existing")
        result = self.invoke()
        if result.returncode != 1:
            self.fail("Stale output did not block upload")
        self.assertEqual(self.output.read_text(), "existing")


if __name__ == "__main__":
    unittest.main()
