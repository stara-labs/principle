"""Record what the automatic customer staging job actually verified."""
import json
import os
from pathlib import Path
import re
import subprocess
import sys

REPOSITORY = "stara-labs/principle"
WORKFLOW = f"{REPOSITORY}/.github/workflows/staging-image-publish.yml@refs/heads/main"
SERVICE = "principle-staging-app"
IMAGE = "us-central1-docker.pkg.dev/principle-staging-202611/staging-app-images/app"
MAX_SAFE_INTEGER = 2**53 - 1  # The consuming harness reads JavaScript numbers.


def run_number(name):
    value = os.environ[name]
    if not re.fullmatch("[1-9][0-9]*", value) or int(value) > MAX_SAFE_INTEGER:
        raise ValueError
    return int(value)


def candidate_job(run, attempt, commit):
    # GITHUB_JOB is the job key. Resolve its numeric ID within this attempt.
    resource = f"repos/{REPOSITORY}/actions/runs/{run}/attempts/{attempt}/jobs?per_page=100"
    response = subprocess.run(
        ["gh", "api", resource], capture_output=True, check=True, timeout=20
    )
    page = json.loads(response.stdout)
    jobs = page["jobs"]
    if not isinstance(jobs, list) or len(jobs) != page["total_count"]:
        raise ValueError
    job, = [entry for entry in jobs if entry["name"] == "candidate"]
    if type(job["run_id"]) is not int or type(job["run_attempt"]) is not int:
        raise ValueError
    if job["run_id"] != run or job["run_attempt"] != attempt or job["head_sha"] != commit:
        raise ValueError
    job_id = job["id"]
    if type(job_id) is not int or not 0 < job_id <= MAX_SAFE_INTEGER:
        raise ValueError
    return job_id


def receipt():
    required = {
        "GITHUB_REPOSITORY": REPOSITORY,
        "GITHUB_WORKFLOW_REF": WORKFLOW,
        "GITHUB_EVENT_NAME": "push",
        "GITHUB_REF": "refs/heads/main",
        "GITHUB_JOB": "candidate",
        "PROMOTION_OUTCOME": "success",
    }
    if any(os.environ[key] != value for key, value in required.items()):
        raise ValueError
    run = run_number("GITHUB_RUN_ID")
    attempt = run_number("GITHUB_RUN_ATTEMPT")
    commit = os.environ["GITHUB_SHA"]
    if not re.fullmatch("[a-f0-9]{40}", commit) or commit != os.environ["EXPECTED_SHA"]:
        raise ValueError
    revision = os.environ["VERIFIED_REVISION"]
    if revision != f"{SERVICE}-{run}-{attempt}":
        raise ValueError
    image, _, digest = os.environ["DIGEST"].partition("@")
    if image != IMAGE or not re.fullmatch("sha256:[a-f0-9]{64}", digest):
        raise ValueError
    return {
        "version": 1,
        "repository": REPOSITORY,
        "mergeCommit": commit,
        "environment": "staging",
        "service": SERVICE,
        "revision": revision,
        "imageDigest": digest,
        "runId": run,
        "runAttempt": attempt,
        "jobId": candidate_job(run, attempt, commit),
        "cases": [
            {"id": "private-serving-smoke", "outcome": "passed"},
            {"id": "anonymous-iap-redirects", "outcome": "passed"},
        ],
    }


if __name__ == "__main__":
    try:
        result = receipt()
        folder = Path(os.environ["RUNNER_TEMP"]) / "staging-checks"
        folder.mkdir(mode=0o700)
        with (folder / "result.json").open("x", encoding="utf-8") as output:
            json.dump(result, output)
    except (KeyError, TypeError, ValueError, OSError, subprocess.SubprocessError):
        sys.exit("Staging receipt unavailable. Check the serving revision before any retry.")
