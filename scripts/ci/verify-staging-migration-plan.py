"""Read a private OpenTofu JSON plan on stdin. Never display input or apply it."""
from copy import deepcopy
import json
import re
import sys

PROJECT = "principle-staging-202611"
REGION = "us-central1"
REGISTRY = f"{REGION}-docker.pkg.dev/{PROJECT}/staging-app-images/"
FROZEN = REGISTRY + "app@sha256:4cd8cc11fe7971b2b91d3dd1703b3f17eef8e321723dcb64b8a3297bf2fefb79"
PROVIDER = "registry.opentofu.org/hashicorp/google"
MIGRATION = "google_cloud_run_v2_job.migration[0]"
SMOKE = "google_cloud_run_v2_job.smoke[0]"
SERVICE = "google_cloud_run_v2_service.app[0]"

# This is a one-time review of the deployed root. A partial or newly expanded
# inventory needs fresh review, even when every other reported action is no-op.
INVENTORY = {
    MIGRATION, SMOKE, SERVICE,
    "google_artifact_registry_repository.app",
    "google_cloud_run_v2_service_iam_member.smoke_invoker[0]",
    'google_project_iam_member.app_cloudsql_client["migration"]',
    'google_project_iam_member.app_cloudsql_client["runtime"]',
    "google_secret_manager_secret_iam_member.migration_database[0]",
    "google_secret_manager_secret_iam_member.runtime_database[0]",
    "google_service_account.migration",
    "google_service_account.runtime",
    "google_service_account.smoke",
    "google_sql_database.app",
    "google_sql_database_instance.app",
}


def require(condition):
    # All failures use one fixed message. Never put plan values in an exception.
    if not condition:
        raise ValueError()


def unique_object(pairs):
    result = dict(pairs)
    require(len(result) == len(pairs))
    return result


def same_json(left, right):
    # Python equality alone equates true with 1 and false with 0.
    return json.dumps(left, sort_keys=True, allow_nan=False) == json.dumps(right, sort_keys=True, allow_nan=False)


def fully_known(mask):
    # OpenTofu marks computed fields with a nested after_unknown mask.
    if isinstance(mask, dict):
        return all(fully_known(value) for value in mask.values())
    if isinstance(mask, list):
        return all(fully_known(value) for value in mask)
    return mask is False


def only(items):
    require(isinstance(items, list) and len(items) == 1)
    return items[0]


def index_resources(entries, *, configured=False):
    require(isinstance(entries, list))
    # Configuration lists each declaration once. State and changes list
    # every instance, including both Cloud SQL client bindings.
    expected = {address.split("[")[0] for address in INVENTORY} if configured else INVENTORY
    require(len(entries) == len(expected))
    result = {}
    for entry in entries:
        address = entry["address"]
        require(entry["mode"] == "managed")
        require(address in expected and address not in result)
        declaration = entry["type"] + "." + entry["name"]
        require(address.split("[")[0] == declaration)
        if configured:
            require(entry["provider_config_key"] == "google")
        else:
            require(entry["provider_name"] == PROVIDER)
            index = "" if "index" not in entry else "[" + json.dumps(entry["index"]) + "]"
            require(address == declaration + index)
        result[address] = entry
    return result


def snapshot(state):
    root = state["root_module"]
    require(not root.get("child_modules") and not state.get("outputs"))
    return {key: item["values"] for key, item in index_resources(root["resources"]).items()}


def verify_changes(plan, tools):
    before = snapshot(plan["prior_state"]["values"])
    after = snapshot(plan["planned_values"])
    changes = index_resources(plan["resource_changes"])
    for address, resource in changes.items():
        require(not {"previous_address", "deposed", "action_reason"} & resource.keys())
        change = resource["change"]
        require(set(change) == {
            "before", "after", "actions", "after_unknown", "before_sensitive", "after_sensitive"
        })
        require(fully_known(change["after_unknown"]))
        require(same_json(change["before_sensitive"], change["after_sensitive"]))
        require(isinstance(before[address], dict) and before[address])
        require(same_json(change["before"], before[address]))
        require(same_json(change["after"], after[address]))
        expected_actions = ["update"] if address == MIGRATION else ["no-op"]
        require(change["actions"] == expected_actions)

    # Derive the only permitted result independently of the proposed values.
    # Copy the job before editing so the caller's evidence stays intact.
    expected_job = deepcopy(before[MIGRATION])
    template = only(expected_job["template"])
    task = only(template["template"])
    container = only(task["containers"])
    require(container["image"] == FROZEN)
    container["image"] = tools
    require(same_json({**before, MIGRATION: expected_job}, after))
    return after


def verified_workload(resource, role):
    service = role == "runtime"
    name = "principle-staging-app" + ("" if service else "-" + role)
    kind = "services" if service else "jobs"
    require(resource["project"] == PROJECT and resource["location"] == REGION)
    require(resource["name"] == name)
    require(resource["id"] == f"projects/{PROJECT}/locations/{REGION}/{kind}/{name}")
    require(resource["deletion_protection"] is True)
    template = only(resource["template"])
    if service:
        task = template
    else:
        require(same_json(template["task_count"], 1))
        require(same_json(template["parallelism"], 1))
        task = only(template["template"])
        require(same_json(task["max_retries"], 0))
    require(task["service_account"] == f"stage-app-{role}@{PROJECT}.iam.gserviceaccount.com")
    return task, only(task["containers"])


def verify_database_access(task, container, role, variables):
    network = only(task["vpc_access"])
    interface = only(network["network_interfaces"])
    require(network["egress"] == "PRIVATE_RANGES_ONLY" and not network.get("connector"))
    for key, variable in (("network", "network_name"), ("subnetwork", "subnet_name")):
        require(re.fullmatch("principle-staging-[a-z0-9-]+", interface[key]))
        require(interface[key] == variables[variable]["value"])

    env = {item["name"]: item for item in container["env"]}
    require(len(container["env"]) == 2)
    require(env["CLOUD_SQL_INSTANCE"]["value"] == f"{PROJECT}:{REGION}:principle-staging-app")
    require(not env["CLOUD_SQL_INSTANCE"].get("value_source"))
    require(env["DATABASE_URL"].get("value") in (None, ""))
    source = only(env["DATABASE_URL"]["value_source"])
    ref = only(source["secret_key_ref"])
    require(ref["secret"] == f"principle-staging-app-{role}-database-url")
    require(re.fullmatch("[1-9][0-9]*", ref["version"]))
    require(ref["version"] == variables["app_release"]["value"][role + "_db_secret_version"])


def verify_image_pins(tools, serving):
    require(re.fullmatch(re.escape(REGISTRY) + "database-tools@sha256:[0-9a-f]{64}", tools))
    require(re.fullmatch(re.escape(REGISTRY) + "app@sha256:[0-9a-f]{64}", serving))
    tools_digest = tools.partition("@")[2]
    require(tools_digest not in (serving.partition("@")[2], FROZEN.partition("@")[2]))


def verify_plan_and_provider(plan):
    require(plan["format_version"] == "1.2" and plan["terraform_version"] == "1.13.10")
    require(plan["errored"] is False and plan.get("complete", True) is True)
    require(plan.get("applyable", True) is True)
    for key in ("resource_drift", "deferred_changes", "action_invocations"):
        require(plan.get(key, []) == [])
    require(plan.get("output_changes", {}) == {})

    config = plan["configuration"]
    require(set(config["provider_config"]) == {"google"})
    provider = config["provider_config"]["google"]
    require(provider["full_name"] == PROVIDER and provider["version_constraint"] == "8.12.0")
    require(not config["root_module"].get("module_calls"))
    index_resources(config["root_module"]["resources"], configured=True)


def verify_release_inputs(plan, tools, serving):
    variables = plan["variables"]
    require(set(variables) == {"app_release", "network_name", "subnet_name"})
    require(len(plan["checks"]) == len(variables))
    require({check["address"]["name"] for check in plan["checks"]} == set(variables))
    for check in plan["checks"]:
        require(check["address"]["kind"] == "var")
        require(check["status"] == "pass" and only(check["instances"])["status"] == "pass")
    release = variables["app_release"]["value"]
    require(release["migration_image"] == tools and release["image"] == serving)


def verify_workloads(planned, variables, serving):
    task, container = verified_workload(planned[MIGRATION], "migration")
    require(task["timeout"] == "300s" and not container.get("working_dir"))
    require(container["command"] == ["sh", "-c"])
    require(container["args"] == ["node src/migrate.ts migrate && node src/migrate.ts seed"])
    verify_database_access(task, container, "migration", variables)

    # OpenTofu ignores image changes on these workloads. An unchanged image
    # can still disagree with the serving digest verified by the operator.
    runtime, app = verified_workload(planned[SERVICE], "runtime")
    verify_database_access(runtime, app, "runtime", variables)
    smoke, probe = verified_workload(planned[SMOKE], "smoke")
    require(smoke["timeout"] == "120s" and probe["command"] == ["node"])
    require(probe["args"] == ["src/staging-smoke.mjs"] and not probe.get("env"))
    require(serving == app["image"] == probe["image"])


def verify(plan, tools, serving):
    verify_image_pins(tools, serving)
    verify_plan_and_provider(plan)
    verify_release_inputs(plan, tools, serving)
    planned = verify_changes(plan, tools)
    verify_workloads(planned, plan["variables"], serving)


if __name__ == "__main__":
    try:
        expected_tools, expected_serving = sys.argv[1:]
        document = json.load(sys.stdin, object_pairs_hook=unique_object)
        verify(document, expected_tools, expected_serving)
    except (ValueError, KeyError, TypeError, AttributeError, RecursionError, OSError):
        sys.exit("Hold the staging migration cutover. Check the private plan and release pins.")
    print("Verified one staging migration image substitution. Separate approval required.")
