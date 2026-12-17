import json
import os
import stat
import subprocess
import sys
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.join(ROOT, "bin"))
import _credential_registry as cr  # noqa: E402

ROLLOUT = os.path.join(ROOT, "ops", "rollout-secrets-store.sh")


class Wave3cRegistryTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.creds = {c["id"]: c for c in cr.load_registry(os.path.join(ROOT, "ops", "credentials.yaml"))}

    def test_moved_credentials_live_in_secrets_store_without_worker_homes(self):
        moved = {cid: c for cid, c in self.creds.items() if c.get("move")}
        self.assertEqual(len(moved), 30)
        for cid, cred in moved.items():
            homes = cred.get("homes") or []
            self.assertTrue(any(h.startswith("secrets-store:") and h.endswith("@workers") for h in homes), cid)
            self.assertFalse(any(h.startswith("worker:") for h in homes), cid)
            old = cred["move"]["from"]
            old_list = old if isinstance(old, list) else [old]
            self.assertTrue(all(h.startswith("worker:") for h in old_list), cid)
            for home in old_list:
                script = home.split(":", 2)[1]
                self.assertIn(f"worker:{script}", cred.get("consumers") or [], cid)
            self.assertIn(cred["move"]["new_value"], ("generate", "value-env", "signing-key"), cid)
            self.assertIn(cred["rotation"]["method"], ("generate", "issuer", "runbook", "signing-key"), cid)

    def test_shared_store_names_match_across_workers(self):
        expected = {
            "platform-internal-token": "platform-internal-token",
            "gateway-assertion-token": "gateway-assertion-token",
            "evidence-provider-token-dashboard": "evidence-provider-token-dashboard",
            "sandbox-token": "sandbox-token",
            "sandbox-proof-token": "sandbox-token-proof",
        }
        for cid, store_name in expected.items():
            self.assertIn(f"secrets-store:{store_name}@workers", self.creds[cid]["homes"], cid)
        self.assertIn("worker:headless-platform", self.creds["gateway-assertion-token"]["consumers"])
        self.assertIn("worker:headless-sandbox", self.creds["gateway-assertion-token"]["consumers"])
        self.assertIn("worker:headless-sandbox-proof", self.creds["gateway-assertion-token"]["consumers"])
        self.assertIn("worker:wh-evidence", self.creds["platform-internal-token"]["consumers"])
        self.assertIn("worker:headless-platform", self.creds["platform-internal-token"]["consumers"])

    def test_proof_secrets_are_not_the_live_values(self):
        live = self.creds["sandbox-token"]
        proof = self.creds["sandbox-proof-token"]
        self.assertIn("secrets-store:sandbox-token@workers", live["homes"])
        self.assertNotIn("secrets-store:sandbox-token-proof@workers", live["homes"])
        self.assertEqual(proof["homes"], ["secrets-store:sandbox-token-proof@workers"])
        self.assertNotEqual(live["rotation"]["verify"], proof["rotation"]["verify"] or [])

    def test_platform_generated_vs_issuer_value_env_classification(self):
        expected = {
            "session-secret": ("generate", "generate"),
            "platform-internal-token": ("generate", "generate"),
            "evidence-provider-token-dashboard": ("generate", "generate"),
            "stripe-webhook-secret": ("value-env", "issuer"),
            "github-code-token": ("value-env", "issuer"),
            "dashboard-unsplash-key": ("value-env", "issuer"),
            "site-token-key": ("value-env", "runbook"),
            "operator-password-hash": ("value-env", "runbook"),
            "tenant-assertion-jwk": ("signing-key", "signing-key"),
        }
        for cid, (new_value, method) in expected.items():
            self.assertEqual(self.creds[cid]["move"]["new_value"], new_value, cid)
            self.assertEqual(self.creds[cid]["rotation"]["method"], method, cid)

    def test_store_rotation_has_no_worker_redeploy_or_secret_put_verification(self):
        for cid, cred in self.creds.items():
            if not cred.get("move"):
                continue
            blob = json.dumps(cred.get("rotation") or {})
            self.assertNotIn("wrangler secret put", blob, cid)
            self.assertNotIn("wrangler secret list", blob, cid)
            self.assertNotIn("deploy wh-evidence", blob, cid)

    def test_clerk_stays_a_classic_worker_secret(self):
        clerk = self.creds["clerk-secret-key"]
        self.assertNotIn("move", clerk)
        self.assertIn("worker:headless-platform:CLERK_SECRET_KEY", clerk["homes"])
        self.assertIn("CLERK_SECRET_KEY", clerk["notes"])
        self.assertIn("process.env", clerk["notes"])
        self.assertIn("synchronously", clerk["notes"])


class RolloutDryRunTest(unittest.TestCase):
    def run_script(self, *args, env=None):
        full = os.environ.copy()
        full.setdefault("ROLLOUT_EDITORIAL_URL", "fixture-value-never-print")
        if env:
            full.update(env)
        return subprocess.run(["bash", ROLLOUT, *args], capture_output=True, text=True, env=full)

    def test_default_is_dry_run_and_prints_full_ordered_plan(self):
        proc = self.run_script()
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertIn("dry-run: no values read", proc.stdout)
        self.assertIn("ba88b39e3bf346f0b2c4ebd4155a195d", proc.stdout)
        order = [
            "editorial-url",
            "evidence-provider-url",
            "operator-password-hash",
            "dashboard-unsplash-key",
            "session-secret",
            "stripe-webhook-secret",
            "github-code-token",
            "cloudflare-sites-token",
            "site-signing-jwk",
            "site-token-key",
            "tenant-assertion-jwk",
            "editorial-platform-token",
            "evidence-provider-token-dashboard",
            "evidence-provider-token-editorial",
            "platform-internal-token",
            "ingest-token",
            "ops-token",
            "gateway-assertion-token",
            "sandbox-token",
            "sandbox-proof-token",
            "gateway-crawlseo-token",
            "gateway-crawlseo-token-proof",
            "gateway-editorial-token",
            "gateway-evidence-token",
            "gateway-evidence-token-proof",
            "sandbox-github-read-token",
            "sandbox-github-read-token-proof",
            "evidence-crawlseo-token",
            "workspace-gateway-token",
            "stripe-secret-key",
        ]
        positions = [proc.stdout.index(f"] {cid} ") for cid in order]
        self.assertEqual(positions, sorted(positions))
        self.assertNotIn("fixture-value-never-print", proc.stdout + proc.stderr)
        self.assertIn("window:", proc.stdout)
        self.assertIn("secrets-store:sandbox-token-proof@workers", proc.stdout)

    def test_apply_requires_issuer_values_before_mutating(self):
        proc = self.run_script("--apply", "--only", "stripe-webhook-secret", env={"ROLLOUT_STRIPE_WEBHOOK_SECRET": ""})
        self.assertEqual(proc.returncode, 2)
        self.assertIn("ROLLOUT_STRIPE_WEBHOOK_SECRET", proc.stderr)

    def test_only_selects_one_credential(self):
        proc = self.run_script("--only", "sandbox-proof-token")
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertIn("sandbox-proof-token", proc.stdout)
        self.assertNotIn("] session-secret ", proc.stdout)


class RolloutApplyTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.base = self.tmp.name
        self.account = "acctfixture012345678901234567890"
        self.store = "ba88b39e3bf346f0b2c4ebd4155a195d"
        self.secrets = []
        outer = self

        class Handler(BaseHTTPRequestHandler):
            def _serve(self, method):
                length = int(self.headers.get("content-length") or 0)
                raw = self.rfile.read(length) if length else b""
                body = json.loads(raw.decode("utf-8")) if raw else None
                path = self.path.split("?", 1)[0]
                prefix = f"/accounts/{outer.account}"
                base = f"/secrets_store/stores/{outer.store}/secrets"
                if not path.startswith(prefix):
                    status, payload = 404, {"success": False}
                else:
                    p = path[len(prefix):]
                    if p == base and method == "GET":
                        status, payload = 200, {"success": True, "result": list(outer.secrets),
                                                "result_info": {"page": 1, "per_page": 100,
                                                                "count": len(outer.secrets),
                                                                "total_count": len(outer.secrets)}}
                    elif p == base and method == "POST":
                        items = body if isinstance(body, list) else []
                        result = []
                        for item in items:
                            rec = {"id": f"sec-{len(outer.secrets) + 1}", "name": item.get("name"), "scopes": item.get("scopes")}
                            outer.secrets.append(rec)
                            result.append(rec)
                        status, payload = 200, {"success": True, "result": result}
                    else:
                        status, payload = 404, {"success": False}
                data = json.dumps(payload).encode()
                self.send_response(status)
                self.send_header("content-type", "application/json")
                self.send_header("content-length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def do_GET(self): self._serve("GET")
            def do_POST(self): self._serve("POST")
            def log_message(self, *args): pass

        self.server = HTTPServer(("127.0.0.1", 0), Handler)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.addCleanup(self.server.shutdown)
        self.addCleanup(self.server.server_close)
        self.base_url = f"http://127.0.0.1:{self.server.server_address[1]}"
        cf_env = os.path.join(self.base, "cloudflare.env")
        with open(cf_env, "w", encoding="utf-8") as fh:
            fh.write(f"CLOUDFLARE_ACCOUNT_ID={self.account}\nCLOUDFLARE_SANDBOX_TOKEN=fixture-token\n")
        os.chmod(cf_env, 0o600)
        self.cf_env = cf_env
        self.worker_dir = os.path.join(self.base, "platform")
        os.makedirs(os.path.join(self.worker_dir, "apps", "web"))
        with open(os.path.join(self.worker_dir, "apps", "web", "wrangler.jsonc"), "w", encoding="utf-8") as fh:
            fh.write('''{
  "name": "headless-platform",
  "main": "worker.mjs",
  // fixture config with comments
  "secrets_store_secrets": [
    { "binding": "AI_GATEWAY_TOKEN", "store_id": "ba88b39e3bf346f0b2c4ebd4155a195d", "secret_name": "ai-gateway-token" }
  ],
  "vars": { "AI_GATEWAY_URL": "https://gateway.example" }
}
''')
        self.record = os.path.join(self.base, "wrangler-record.jsonl")
        self.fake_wrangler = os.path.join(self.base, "fake-wrangler")
        with open(self.fake_wrangler, "w", encoding="utf-8") as fh:
            fh.write(
                "#!/usr/bin/env python3\n"
                "import json, os, sys\n"
                f"open({self.record!r}, 'a').write(json.dumps({{'argv': sys.argv[1:], 'cwd': os.getcwd()}}) + '\\n')\n"
            )
        os.chmod(self.fake_wrangler, 0o755)

    def tearDown(self):
        self.tmp.cleanup()

    def test_apply_writes_store_deploys_with_binding_then_deletes_old_secret(self):
        new_url = "https://editorial-fixture.test/base"
        env = os.environ.copy()
        env.update({
            "CLOUDFLARE_ENV_FILE": self.cf_env,
            "CLOUDFLARE_API_BASE": self.base_url,
            "SECRETS_STORE_ID": self.store,
            "CLOUDFLARE_ACCOUNT_ID": self.account,
            "CLOUDFLARE_SANDBOX_TOKEN": "fixture-token",
            "HEADLESS_PLATFORM_DIR": self.worker_dir,
            "WRANGLER_CMD": self.fake_wrangler,
            "ROLLOUT_EDITORIAL_URL": new_url,
        })
        proc = subprocess.run(
            ["bash", ROLLOUT, "--apply", "--only", "editorial-url"],
            capture_output=True, text=True, env=env,
        )
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertEqual([s["name"] for s in self.secrets], ["editorial-url"])
        calls = [json.loads(line) for line in open(self.record, encoding="utf-8")]
        deploy = next(c for c in calls if c["argv"][0] == "deploy")
        self.assertIn("--config", deploy["argv"])
        self.assertEqual(deploy["cwd"], self.worker_dir)
        delete = next(c for c in calls if c["argv"][:2] == ["secret", "delete"])
        self.assertEqual(delete["argv"][2], "EDITORIAL_URL")
        self.assertEqual(delete["argv"][4], "headless-platform")
        self.assertNotIn(new_url, proc.stdout + proc.stderr)
        self.assertFalse(any(name.startswith(".rollout-wrangler-") for name in os.listdir(os.path.join(self.worker_dir, "apps", "web"))))


if __name__ == "__main__":
    unittest.main()
