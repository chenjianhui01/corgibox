import subprocess
import unittest
from unittest.mock import patch

import protect_main as rules
from build_cache import ROOT


class ProtectionTests(unittest.TestCase):
    def test_local_guard(self):
        def push(source, new, dest="main", old="HEAD"):
            row = f"{source} {new} refs/heads/{dest} {old}\n"
            return subprocess.run(["sh", "scripts/pre-push"], input=row, cwd=ROOT,
                                  text=True, capture_output=True).returncode
        self.assertEqual(push("main", "HEAD"), 0)
        self.assertEqual(push("main", "HEAD", old="0" * 40), 0)
        self.assertNotEqual(push("(delete)", "0" * 40), 0)
        self.assertNotEqual(push("main", "unknown-object"), 0)
        self.assertEqual(push("(delete)", "0" * 40, "feature/test"), 0)

    @patch.object(rules, "api")
    def test_ruleset_only_created_when_requested(self, api):
        repo = {"id": 1511118152, "default_branch": "main"}
        api.side_effect = [repo, []]
        with self.assertRaises(SystemExit):
            rules.protect()
        self.assertEqual(api.call_count, 2)
        saved = dict(rules.RULESET, id=9)
        api.side_effect = [repo, [], saved, saved]
        rules.protect(True)
        api.assert_any_call("/rulesets", rules.RULESET)
        api.reset_mock()
        api.side_effect = [repo, [saved], dict(saved, enforcement="disabled")]
        with self.assertRaises(SystemExit):
            rules.protect(True)
        self.assertTrue(all(len(c.args) == 1 for c in api.call_args_list))
