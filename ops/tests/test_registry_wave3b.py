import os
import sys
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.join(ROOT, "bin"))
import _credential_registry as cr  # noqa: E402


class Wave3bRegistryTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.creds = {c["id"]: c for c in cr.load_registry(os.path.join(ROOT, "ops", "credentials.yaml"))}

    def test_ai_gateway_token_has_host_and_worker_store_homes_and_consumers(self):
        cred = self.creds["ai-gateway-token"]
        self.assertIn("/SOCIAL/configs/ai-gateway.env:AI_GATEWAY_TOKEN", cred["homes"])
        self.assertIn("secrets-store:ai-gateway-token@workers", cred["homes"])
        kinds = [cr.parse_home(home) for home in cred["homes"]]
        self.assertIn(("secrets-store", "ai-gateway-token", ["workers"]), kinds)
        for consumer in (
            "editorial.service",
            "cicero-web.service",
            "worker:headless-platform",
            "worker:wh-evidence",
            "worker:headless-sandbox",
            "worker:headless-sandbox-proof",
        ):
            self.assertIn(consumer, cred["consumers"])

    def test_provider_key_old_homes_removed_after_wave_3b(self):
        editorial_gateway_homes = {
            "ai-editorial-opencode": "ai-gateway-key:opencode-go:default",
            "ai-editorial-commandcode": "ai-gateway-key:commandcode:default",
            "ai-editorial-openrouter": "ai-gateway-key:openrouter:default",
            "ai-editorial-deepseek": "ai-gateway-key:deepseek:default",
        }
        for cid, gateway_home in editorial_gateway_homes.items():
            cred = self.creds[cid]
            self.assertEqual(cred["homes"], [gateway_home], cid)
            self.assertEqual(cred["rotation"]["method"], "runbook", cid)
            self.assertEqual(cred["status"], "active", cid)
            self.assertNotIn("retire_after", cred, cid)
        for cid in (
            "ai-platform-worker-opencode",
            "ai-platform-worker-commandcode",
            "ai-platform-worker-openrouter",
            "ai-platform-worker-openrouter-api",
            "ai-evidence-deepseek",
            "ai-sandbox-opencode",
            "ai-sandbox-commandcode",
            "ai-sandbox-openrouter",
            "ai-sandbox-proof-opencode",
            "ai-sandbox-proof-commandcode",
            "ai-sandbox-proof-openrouter",
        ):
            cred = self.creds[cid]
            self.assertEqual(cred["homes"], [], cid)
            self.assertEqual(cred["consumers"], [], cid)
            self.assertEqual(cred["status"], "retire", cid)
            self.assertNotIn("retire_after", cred, cid)

    def test_ai_gateway_token_rotation_writes_both_homes(self):
        cred = self.creds["ai-gateway-token"]
        self.assertEqual(cred["rotation"]["method"], "cloudflare-token")
        self.assertEqual(cred["rotation"]["gateway_id"], "weareheadless")
