import os
import sys
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.join(ROOT, "bin"))
import _credential_registry as cr  # noqa: E402


class TenantWixCliApiKeyTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.creds = {c["id"]: c for c in cr.load_registry(os.path.join(ROOT, "ops", "credentials.yaml"))}

    def test_the_wix_cli_api_key_is_a_tenant_credential_from_wix(self):
        cred = self.creds["tenant-wix-cli-api-key"]
        self.assertEqual(cred["class"], "tenant")
        self.assertEqual(cred["issuer"], "Wix")
        self.assertIn("d1:tenant_credentials.secret_sealed", cred["homes"])
        self.assertIn("worker:headless-platform", cred["consumers"])
        self.assertIn("Wix CLI - Git Integration", cred["notes"])
        self.assertIn("owner-created", cred["notes"].lower())
        self.assertIn("no refresh token", cred["notes"].lower())
        self.assertIn('"All sites"', cred["notes"])
        self.assertIn("a site-restricted key cannot reach the headless site's private app, which is account-level; verified 2026-12-17", cred["notes"])
        self.assertIn("Basic + Manage Custom Apps + Manage Code Store Project Code", cred["notes"])
        self.assertNotIn("cli_session", cred["notes"])

    def test_the_removed_session_has_no_registry_entry(self):
        self.assertFalse(any("cli_session" in str(c) for c in self.creds.values()))


if __name__ == "__main__":
    unittest.main()
