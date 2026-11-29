"""Allow an explicitly configured staging IPv4 reservation, and nothing else."""
import json
import sys

ADDRESS = "google_compute_global_address.staging"
EXPECTED = {
    "project": "principle-staging-202611",
    "name": "principle-staging-edge",
    "address_type": "EXTERNAL",
    "ip_version": "IPV4",
}

def allowed(plan):
    changes = [c for c in plan.get("resource_changes", []) if c.get("mode") == "managed"]
    if len(changes) != 1 or changes[0].get("address") != ADDRESS:
        return False
    change = changes[0].get("change", {})
    if change.get("actions") not in (["create"], ["no-op"]):
        return False
    configured = [
        r for r in plan.get("configuration", {}).get("root_module", {}).get("resources", [])
        if r.get("mode") == "managed"
    ]
    if len(configured) != 1 or configured[0].get("address") != ADDRESS:
        return False
    expressions = configured[0].get("expressions", {})
    actual = change.get("after") or {}
    # The provider can defer optional/default attributes until apply. Require the
    # exact literals in the configuration and reject conflicting planned values.
    return all(
        expressions.get(k, {}).get("constant_value") == v
        and actual.get(k) in (None, v)
        for k, v in EXPECTED.items()
    )

if __name__ == "__main__":
    sys.exit(0 if allowed(json.load(sys.stdin)) else 1)
