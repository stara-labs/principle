"""Build a narrow, read-only policy overlay for PRI-80. No API calls or apply."""
import copy
import json
from pathlib import Path
import sys

PROJECT = "principle-staging-202611"
MARKER = f"//run.googleapis.com/projects/{PROJECT}/locations/us-central1/services/principle-staging-marker"
PROJECT_RESOURCE = f"//cloudresourcemanager.googleapis.com/projects/{PROJECT}"
RELEASE = f"serviceAccount:stage-release@{PROJECT}.iam.gserviceaccount.com"
INFRA = f"serviceAccount:stage-infra@{PROJECT}.iam.gserviceaccount.com"
DEVELOPER = "roles/run.developer"
INVOKER = "roles/run.invoker"
OPERATION_READER = f"projects/{PROJECT}/roles/PrincipleMarkerOperationReader"
REMOVE = {DEVELOPER: {RELEASE, INFRA}, INVOKER: {RELEASE}}


def require(predicate, message):
    if not predicate:
        raise ValueError(message)


def normalize(policy):
    require(isinstance(policy, dict) and isinstance(policy.get("etag"), str)
            and policy["etag"] and policy.get("version", 1) in (1, 3),
            "Use an etag-bearing live IAM policy")
    bindings = policy.get("bindings", [])
    require(isinstance(bindings, list), "Invalid bindings")
    for binding in bindings:
        require(isinstance(binding, dict) and isinstance(binding.get("role"), str)
                and isinstance(binding.get("members"), list)
                and all(isinstance(member, str) for member in binding["members"])
                and len(set(binding["members"])) == len(binding["members"]),
                "Invalid binding shape")
        require(not binding.get("condition") or policy.get("version") == 3,
                "Conditional bindings require a version 3 read")
    result = copy.deepcopy(policy)
    result["bindings"] = copy.deepcopy(bindings)
    return result


def add(policy, role, members):
    match = [b for b in policy["bindings"] if b["role"] == role and not b.get("condition")]
    require(len(match) <= 1, "Ambiguous unconditioned binding")
    if match:
        match[0]["members"] = sorted(set(match[0]["members"]) | members)
    else:
        policy["bindings"].append({"role": role, "members": sorted(members)})


def plan(project, service):
    new_project, new_service = normalize(project), normalize(service)
    seen = set()
    for b in new_project["bindings"]:
        affected = set(b["members"]) & REMOVE.get(b["role"], set())
        if not affected:
            # Never silently accept an alternate broad Cloud Run writer grant.
            if set(b["members"]) & {RELEASE, INFRA} and b["role"] in (
                "roles/run.admin", "roles/run.editor", "roles/editor", "roles/owner", "roles/run.serviceAgent",
                "roles/run.sourceDeveloper", "roles/run.servicesInvoker",
                "roles/run.jobsExecutor", "roles/run.jobsExecutorWithOverrides",
            ):
                raise ValueError("Unexpected broad grant for a marker identity")
            continue
        require(not b.get("condition") and b["role"] not in seen
                and affected == REMOVE[b["role"]],
                "Marker grants differ from the reviewed starting state")
        seen.add(b["role"])
        b["members"] = [m for m in b["members"] if m not in affected]
    require(seen == REMOVE.keys(), "Expected marker project grants are missing")
    new_project["bindings"] = [b for b in new_project["bindings"] if b["members"]]
    add(new_project, OPERATION_READER, {RELEASE, INFRA})
    add(new_service, DEVELOPER, {RELEASE, INFRA})
    add(new_service, INVOKER, {RELEASE})
    return new_project, new_service


def main(argv):
    if len(argv) != 4:
        raise SystemExit("Usage: marker_iam_plan.py PROJECT_BEFORE SERVICE_BEFORE OUT_DIR")
    project, service = (json.loads(Path(p).read_text()) for p in argv[1:3])
    dest = Path(argv[3])
    require(dest.is_dir() and dest.stat().st_mode & 0o077 == 0, "Use an existing private directory")
    new_project, new_service = plan(project, service)
    files = {
        "project-after.json": new_project,
        "service-after.json": new_service,
        "replay.json": {"config": {"logSource": "RECENT_ACCESSES", "policyOverlay": {
            PROJECT_RESOURCE: new_project, MARKER: new_service
        }}},
    }
    for name, obj in files.items():
        with (dest / name).open("x") as output:
            json.dump(obj, output, indent=2)
            output.write("\n")


if __name__ == "__main__":
    main(sys.argv)
