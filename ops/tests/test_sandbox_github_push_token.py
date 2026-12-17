import os
import sys
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.join(ROOT, "bin"))
import _credential_registry as cr  # noqa: E402


class SandboxGithubPushTokenTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.creds = {c["id"]: c for c in cr.load_registry(os.path.join(ROOT, "ops", "credentials.yaml"))}

    def test_the_push_token_is_active_for_the_sandbox_worker(self):
        cred = self.creds["sandbox-github-push-token"]
        self.assertEqual(cred["status"], "active")
        self.assertEqual(cred["class"], "external")
        self.assertEqual(cred["issuer"], "GitHub")
        self.assertIn("GITHUB_PUSH_TOKEN", [name["name"] for name in cred["names"]])
        self.assertIn("worker:headless-sandbox:GITHUB_PUSH_TOKEN", cred["homes"])
        self.assertIn("worker:headless-sandbox", cred["consumers"])
        self.assertIn("Created 2026-12-17", cred["notes"])
        self.assertIn("90-day expiry 2027-03-17", cred["notes"])
        self.assertIn("fingerprint 54ca9335", cred["notes"])
        self.assertIn("all repositories of weareheadless", cred["notes"])
        self.assertIn("Contents read/write", cred["notes"])
        self.assertNotIn("move", cred)


if __name__ == "__main__":
    unittest.main()
