"""Exercise the stdin guard with the staging-app root's offline Google mock."""
import json
from copy import deepcopy
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

GUARD = Path(__file__).resolve().parents[2] / "scripts/ci/verify-staging-migration-plan.py"
PROJECT = "principle-staging-202611"
REGISTRY = "us-central1-docker.pkg.dev/principle-staging-202611/staging-app-images/"
FROZEN = REGISTRY + "app@sha256:4cd8cc11fe7971b2b91d3dd1703b3f17eef8e321723dcb64b8a3297bf2fefb79"
TOOLS = REGISTRY + "database-tools@sha256:" + "b" * 64
SERVING = REGISTRY + "app@sha256:" + "a" * 64
MIGRATION = "google_cloud_run_v2_job.migration[0]"
SERVICE = "google_cloud_run_v2_service.app[0]"
SMOKE = "google_cloud_run_v2_job.smoke[0]"
HOLD = b"Hold the staging migration cutover. Check the private plan and release pins.\n"
VERIFIED = b"Verified one staging migration image substitution. Separate approval required.\n"


def mock_create():
    # Run from the staging-app directory initialized with -backend=false. The
    # selected test uses mock_provider and plan only. Keep verbose JSON private.
    with TemporaryDirectory() as folder:
        report = Path(folder) / "mock.json"
        result = subprocess.run([
            "tofu", "test", "-filter=tests/staging_app.tftest.hcl", "-verbose", "-json-into=" + str(report)
        ], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=90)
        if result.returncode:
            raise RuntimeError("Offline staging-app provider test failed")
        with report.open() as stream:
            plans = [item["test_plan"] for item in map(json.loads, stream)
                     if item["type"] == "test_plan"
                     and item["@testrun"] == "release_keeps_app_private_and_migration_separate"]
    if len(plans) != 1:
        raise RuntimeError("Expected exactly one staging release mock plan")
    return plans[0]


def workload_task(address, resource):
    template = resource["template"][0]
    return template if address == SERVICE else template["template"][0]


def environment(container):
    return {item["name"]: item for item in container["env"]}


def database_secret(container):
    source = environment(container)["DATABASE_URL"]["value_source"][0]
    return source["secret_key_ref"][0]


def cutover():
    # Keep the actual resource inventory and nested shapes. Supply deterministic
    # computed values and synthesize the pre-cutover state from the mock create.
    plan = mock_create()
    planned = plan["planned_values"]
    values = {entry["address"]: entry["values"] for entry in planned["root_module"]["resources"]}
    for key, role in ((SERVICE, "runtime"), (SMOKE, "smoke"), (MIGRATION, "migration")):
        value = values[key]
        kind = "services" if key == SERVICE else "jobs"
        value["id"] = f"projects/{PROJECT}/locations/us-central1/{kind}/{value['name']}"
        value["project"] = PROJECT
        task = workload_task(key, value)
        task["service_account"] = f"stage-app-{role}@{PROJECT}.iam.gserviceaccount.com"
        for item in task["containers"][0]["env"]:
            if item["name"] == "CLOUD_SQL_INSTANCE":
                item["value"] = f"{PROJECT}:us-central1:principle-staging-app"

    prior = deepcopy(planned)
    plan["prior_state"] = {"values": prior}
    previous = {entry["address"]: entry["values"] for entry in prior["root_module"]["resources"]}
    prior_task = workload_task(MIGRATION, previous[MIGRATION])
    prior_task["containers"][0]["image"] = FROZEN
    # Each change intentionally shares its before/after values with the
    # corresponding snapshot. Field edits then model a consistent plan.
    for entry in plan["resource_changes"]:
        key = entry["address"]
        change = entry["change"]
        change["before"], change["after"] = previous[key], values[key]
        change["actions"] = ["update"] if key == MIGRATION else ["no-op"]
        change["before_sensitive"] = deepcopy(change["after_sensitive"])
    return plan


def run_guard(payload, *pins):
    result = subprocess.run([sys.executable, "-I", GUARD, *pins], input=payload, capture_output=True, timeout=10)
    return result.returncode, result.stdout, result.stderr


class Cutover(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.base = cutover()

    def setUp(self):
        self.plan = deepcopy(self.base)
        self.changes = {item["address"]: item for item in self.plan["resource_changes"]}
        self.change = self.changes[MIGRATION]["change"]
        self.job = self.change["after"]["template"][0]
        self.task = workload_task(MIGRATION, self.change["after"])
        self.container = self.task["containers"][0]

    def check(self, *pins):
        return run_guard(json.dumps(self.plan).encode(), *(pins or (TOOLS, SERVING)))

    def assert_receipt(self, result, *, status, stdout, stderr):
        # A CLI receipt is one contract. Name the failed channels without
        # printing unexpected output, which could contain private plan data.
        actual_status, actual_stdout, actual_stderr = result
        matches = {
            "exit status": actual_status == status,
            "stdout": actual_stdout == stdout,
            "stderr": actual_stderr == stderr,
        }
        mismatches = [name for name, matched in matches.items() if not matched]
        self.assertEqual(mismatches, [], "Unexpected migration guard receipt")

    def assert_held(self, result):
        self.assert_receipt(result, status=1, stdout=b"", stderr=HOLD)

    def assert_changes_held(self, cases):
        for label, target, key, value in cases:
            with self.subTest(label), patch.dict(target, {key: value}):
                self.assert_held(self.check())

    def test_only_frozen_to_approved_tools_passes(self):
        self.assert_receipt(self.check(), status=0, stdout=VERIFIED, stderr=b"")

    def test_untrusted_input_is_never_echoed(self):
        repeated = b'{"private-value":1,"private-value":2,' + json.dumps(self.plan).encode()[1:]
        for label, payload in (
            ("invalid", b"private-value"),
            ("partial", b'{"private-value":'),
            ("duplicate key", repeated),
            ("unexpected shape", b'["private-value"]'),
        ):
            with self.subTest(label):
                self.assert_held(run_guard(payload, TOOLS, SERVING))

    def test_requires_independent_immutable_release_references(self):
        for label, pins in (
            ("missing serving", (TOOLS,)),
            ("different tools", (TOOLS[:-1] + "c", SERVING)),
            ("rebuilt app instead of serving", (TOOLS, SERVING[:-1] + "c")),
            ("tag", (REGISTRY + "database-tools:latest", SERVING)),
            ("wrong repository", (SERVING, SERVING)),
        ):
            with self.subTest(label):
                self.assert_held(self.check(*pins))

    def test_rejects_unreviewed_actions(self):
        for label, action in (
            ("replacement", ["delete", "create"]),
            ("removal", ["delete"]),
            ("create", ["create"]),
            ("no change", ["no-op"]),
        ):
            with self.subTest(label), patch.dict(self.change, actions=action):
                self.assert_held(self.check())

    def test_every_other_resource_must_remain_unchanged(self):
        for key, entry in self.changes.items():
            if key != MIGRATION:
                with self.subTest(key), patch.dict(entry["change"], actions=["update"]):
                    self.assert_held(self.check())

    def test_rejects_other_plan_effects(self):
        for key in ("resource_drift", "deferred_changes", "output_changes", "action_invocations"):
            with self.subTest(key), patch.dict(self.plan, {key: [{"private-value": True}]}):
                self.assert_held(self.check())

    def test_ignored_image_changes_must_still_match_the_serving_pin(self):
        for address in (SERVICE, SMOKE):
            change = self.changes[address]["change"]
            before = workload_task(address, change["before"])["containers"][0]
            after = workload_task(address, change["after"])["containers"][0]
            with self.subTest(address), patch.dict(before, image=FROZEN), patch.dict(after, image=FROZEN):
                self.assert_held(self.check())

    def test_unchanged_job_settings_must_still_match_the_release_contract(self):
        prior_task = workload_task(MIGRATION, self.change["before"])
        prior_container = prior_task["containers"][0]
        prior_secret = database_secret(prior_container)
        planned_secret = database_secret(self.container)
        for label, previous, planned, key, value in (
            ("owner", prior_task, self.task, "service_account", "unapproved"),
            ("retries", prior_task, self.task, "max_retries", 1),
            ("command", prior_container, self.container, "command", ["other"]),
            ("arguments", prior_container, self.container, "args", ["other"]),
            ("secret", prior_secret, planned_secret, "secret", "other"),
            ("version", prior_secret, planned_secret, "version", "latest"),
        ):
            with self.subTest(label), patch.dict(previous, {key: value}), patch.dict(planned, {key: value}):
                self.assert_held(self.check())

    def test_migration_must_replace_the_frozen_image_with_the_approved_tools(self):
        release = self.plan["variables"]["app_release"]["value"]
        prior = workload_task(MIGRATION, self.change["before"])["containers"][0]
        self.assert_changes_held([
            ("old digest", prior, "image", SERVING),
            ("new digest", self.container, "image", TOOLS[:-1] + "c"),
            ("planned migration input", release, "migration_image", SERVING),
            ("ignored service input", release, "image", FROZEN),
        ])

    def test_migration_cannot_change_database_access(self):
        env = environment(self.container)
        network = self.task["vpc_access"][0]
        self.assert_changes_held([
            ("connection", env["CLOUD_SQL_INSTANCE"], "value", "unreviewed"),
            ("identity", self.task, "service_account", "other"),
            ("subnet", network["network_interfaces"][0], "subnetwork", "other"),
            ("inline database value", env["DATABASE_URL"], "value", "private-value"),
            ("credential version", database_secret(self.container), "version", "3"),
            ("egress", network, "egress", "ALL_TRAFFIC"),
        ])

    def test_migration_cannot_change_task_or_container_settings(self):
        self.assert_changes_held([
            ("second task", self.job, "template", [self.task, self.task]),
            ("arguments", self.container, "args", ["other"]),
            ("task count", self.job, "task_count", 2),
            ("boolean replacing integer", self.job, "parallelism", True),
            ("timeout", self.task, "timeout", "301s"),
            ("second container", self.task, "containers", [self.container, self.container]),
            ("unexpected attribute", self.container, "extra", "private-value"),
        ])

    def test_rejects_unknown_or_unreviewed_change_metadata(self):
        unknown_task = {"containers": [{"command": True}]}
        command_mask = {"template": [{"template": [unknown_task]}]}
        self.assert_changes_held([
            ("unknown command", self.change, "after_unknown", command_mask),
            ("unknown smoke", self.changes[SMOKE]["change"], "after_unknown", {"template": True}),
            ("sensitivity", self.change, "after_sensitive", True),
            ("import", self.change, "importing", {"id": "private-value"}),
            ("move", self.changes[MIGRATION], "previous_address", "other"),
            ("provider", self.changes[MIGRATION], "provider_name", "other"),
        ])

    def test_requires_complete_plan_from_reviewed_configuration(self):
        configuration = self.plan["configuration"]
        provider = configuration["provider_config"]["google"]
        self.assert_changes_held([
            ("failed checks", self.plan["checks"][0], "status", "fail"),
            ("plan error", self.plan, "errored", True),
            ("partial", self.plan, "complete", False),
            ("format", self.plan, "format_version", "unknown"),
            ("version", self.plan, "terraform_version", "unknown"),
            ("configuration drift", configuration["root_module"], "resources", []),
            ("provider version", provider, "version_constraint", "9.0"),
            ("missing configuration", self.plan, "configuration", {}),
        ])

    def test_resource_inventory_and_snapshots_must_agree(self):
        changes = self.plan["resource_changes"]
        duplicate = [self.changes[MIGRATION]] * len(changes)
        serving = self.changes[SERVICE]["change"]["after"]
        self.assert_changes_held([
            ("missing resource", self.plan, "resource_changes", changes[:-1]),
            ("extra resource", self.plan, "resource_changes", changes + [self.changes[SERVICE]]),
            ("duplicate resource", self.plan, "resource_changes", duplicate),
            ("missing prior state", self.plan, "prior_state", {}),
            ("inconsistent planned values", self.plan, "planned_values", self.plan["prior_state"]["values"]),
            ("unreported serving change", serving, "name", "other"),
        ])


if __name__ == "__main__":
    unittest.main()
