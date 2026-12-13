import copy
import json
from pathlib import Path
import tempfile
import unittest
from scripts.ops import marker_iam_plan as m


class MarkerIAMPlanTest(unittest.TestCase):
    def setUp(self):
        self.operator = "user:operator@example.invalid"
        self.edge = "serviceAccount:edge@example.invalid"
        self.project = {"version": 3, "etag": "A", "bindings": [
            {"role": m.DEVELOPER, "members": [m.RELEASE, m.INFRA, self.edge]},
            {"role": m.INVOKER, "members": [m.RELEASE]},
            {"role": "roles/owner", "members": [self.operator]},
            {"role": "roles/storage.objectViewer", "members": [m.RELEASE],
             "condition": {"title": "Existing restriction", "expression": "true"}},
        ]}
        self.service = {"version": 1, "etag": "B", "bindings": [
            {"role": m.INVOKER, "members": [self.edge]},
        ]}

    def test_removes_only_named_broad_grants_and_preserves_conditions(self):
        before = copy.deepcopy(self.project)
        project, marker = m.plan(self.project, self.service)
        self.assertEqual(self.project, before)
        self.assertEqual(project["etag"], "A")
        self.assertEqual(marker["etag"], "B")
        self.assertIn(self.project["bindings"][-1], project["bindings"])
        self.assertNotIn(m.INVOKER, {b["role"] for b in project["bindings"]})
        writes = next(b for b in project["bindings"] if b["role"] == m.DEVELOPER)
        self.assertEqual(writes["members"], [self.edge])
        grants = {b["role"]: set(b["members"]) for b in marker["bindings"]}
        self.assertEqual(grants[m.DEVELOPER], {m.RELEASE, m.INFRA})
        self.assertEqual(grants[m.INVOKER], {self.edge, m.RELEASE})

    def test_unexpected_grant_stops(self):
        for role in ("roles/run.admin", "roles/run.editor", "roles/run.servicesInvoker"):
            for principal in (m.RELEASE, m.INFRA):
                with self.subTest(role=role, principal=principal):
                    project = copy.deepcopy(self.project)
                    project["bindings"].append({"role": role, "members": [principal]})
                    with self.assertRaisesRegex(ValueError, "Unexpected broad grant"):
                        m.plan(project, self.service)

    def test_partial_scope_does_not_guess(self):
        self.project["bindings"][0]["members"].remove(m.INFRA)
        with self.assertRaisesRegex(ValueError, "differ"):
            m.plan(self.project, self.service)

    def test_replay_overlays_the_two_exact_resources(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            project, marker = root / "project.json", root / "marker.json"
            project.write_text(json.dumps(self.project))
            marker.write_text(json.dumps(self.service))
            m.main(["marker_iam_plan.py", str(project), str(marker), directory])
            replay = json.loads((root / "replay.json").read_text())
            self.assertEqual(set(replay["config"]["policyOverlay"]), {m.PROJECT_RESOURCE, m.MARKER})
            self.assertEqual(replay["config"]["policyOverlay"][m.PROJECT_RESOURCE]["etag"], "A")

    def test_missing_etag_stops(self):
        del self.service["etag"]
        with self.assertRaisesRegex(ValueError, "etag"):
            m.plan(self.project, self.service)


if __name__ == "__main__":
    unittest.main()
