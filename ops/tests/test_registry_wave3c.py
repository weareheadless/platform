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

G_ORDER = [
    "session-secret",
    "ops-token",
    "cloudflare-sites-token",
    "tenant-assertion-jwk",
    "site-token-key",
    "editorial-platform-token",
    "evidence-provider-token-dashboard",
    "evidence-provider-token-editorial",
    "platform-internal-token",
    "ingest-token",
    "gateway-assertion-token",
    "sandbox-token",
    "sandbox-proof-token",
    "gateway-crawlseo-token",
    "gateway-crawlseo-token-proof",
    "gateway-editorial-token",
    "gateway-evidence-token",
    "gateway-evidence-token-proof",
    "evidence-crawlseo-token",
    "workspace-gateway-token",
]
V_ORDER = ["dashboard-unsplash-key", "stripe-webhook-secret", "stripe-secret-key"]


class Wave3cRegistryTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.creds = {c["id"]: c for c in cr.load_registry(os.path.join(ROOT, "ops", "credentials.yaml"))}

    def test_moved_credentials_live_in_secrets_store_without_worker_homes(self):
        moved = {cid: c for cid, c in self.creds.items() if c.get("move")}
        self.assertEqual(len(moved), 23)
        self.assertEqual(set(moved), set(G_ORDER + V_ORDER))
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
            self.assertIn(cred["move"]["new_value"], ("generate", "value-env", "signing-key", "move"), cid)
            self.assertIn(cred["rotation"]["method"], ("generate", "issuer", "runbook", "signing-key", "move"), cid)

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
        self.assertEqual(
            proof["homes"],
            [
                "secrets-store:sandbox-token-proof@workers",
                "/SOCIAL/configs/sandbox-proof.env:SANDBOX_TOKEN",
            ],
        )
        self.assertIn(
            ("host", "/SOCIAL/configs/sandbox-proof.env", "SANDBOX_TOKEN", None),
            [cr.parse_home(home) for home in proof["homes"]],
        )
        self.assertNotEqual(live["rotation"]["verify"], proof["rotation"]["verify"] or [])

    def test_urls_are_removed_and_never_secrets(self):
        for cid in ("editorial-url", "evidence-provider-url"):
            self.assertNotIn(cid, self.creds)

    def test_classic_worker_secret_exceptions(self):
        expected_homes = {
            "clerk-secret-key": "worker:headless-platform:CLERK_SECRET_KEY",
            "operator-password-hash": "worker:headless-platform:OPERATOR_PASSWORD_HASH",
            "site-signing-jwk": "worker:headless-platform:SITE_SIGNING_JWK",
            "github-code-token": "worker:headless-platform:GITHUB_CODE_TOKEN",
            "sandbox-github-read-token": "worker:headless-sandbox:GITHUB_READ_TOKEN",
            "sandbox-github-read-token-proof": "worker:headless-sandbox-proof:GITHUB_READ_TOKEN",
        }
        for cid, home in expected_homes.items():
            cred = self.creds[cid]
            self.assertNotIn("move", cred, cid)
            self.assertIn(home, cred["homes"], cid)
            self.assertFalse(any(h.startswith("secrets-store:") for h in cred["homes"]), cid)
        self.assertIn("synchronously", self.creds["clerk-secret-key"]["notes"])
        self.assertIn("/login", self.creds["operator-password-hash"]["notes"])
        self.assertIn("publicJwk", self.creds["site-signing-jwk"]["notes"])
        self.assertIn("FRONT_APPROVAL_JWK", self.creds["site-signing-jwk"]["notes"])
        self.assertIn("GitHub App", self.creds["github-code-token"]["notes"])
        self.assertIn("GitHub App", self.creds["sandbox-github-read-token"]["notes"])

    def test_platform_generated_vs_issuer_value_env_classification(self):
        generated = {
            "session-secret": ("generate", "generate"),
            "platform-internal-token": ("generate", "generate"),
            "evidence-provider-token-dashboard": ("generate", "generate"),
            "site-token-key": ("generate", "generate"),
            "tenant-assertion-jwk": ("signing-key", "signing-key"),
        }
        for cid, (new_value, method) in generated.items():
            self.assertEqual(self.creds[cid]["move"]["new_value"], new_value, cid)
            self.assertEqual(self.creds[cid]["rotation"]["method"], method, cid)
        host_move = self.creds["cloudflare-sites-token"]
        self.assertEqual(host_move["move"]["new_value"], "move")
        self.assertEqual(host_move["rotation"]["method"], "move")
        self.assertEqual(
            host_move["rotation"]["source_home"],
            "/SOCIAL/configs/cloudflare-sites.env:CLOUDFLARE_SITES_TOKEN",
        )
        for cid in V_ORDER:
            self.assertEqual(self.creds[cid]["move"]["new_value"], "value-env", cid)
            self.assertEqual(self.creds[cid]["rotation"]["method"], "issuer", cid)

    def test_site_token_key_notes_reseal_route(self):
        cred = self.creds["site-token-key"]
        blob = json.dumps(cred)
        self.assertIn("SITE_TOKEN_KEY_STORE", blob)
        self.assertIn("/api/ops/reseal-site-secrets", blob)
        self.assertIn("oldKey 0", blob)

    def test_store_rotation_has_no_worker_redeploy_or_secret_put_verification(self):
        for cid, cred in self.creds.items():
            if not cred.get("move"):
                continue
            blob = json.dumps(cred.get("rotation") or {})
            self.assertNotIn("wrangler secret put", blob, cid)
            self.assertNotIn("wrangler secret list", blob, cid)
            self.assertNotIn("deploy wh-evidence", blob, cid)

    def test_g_systemd_actions_use_sudo_and_oneshot_result_checks(self):
        def actions(cid):
            rot = self.creds[cid].get("rotation") or {}
            out = list(rot.get("restart") or []) + list(rot.get("verify") or [])
            for phase in rot.get("phases") or []:
                out += list(phase.get("restart") or []) + list(phase.get("verify") or [])
            return [a for a in out if isinstance(a, str)]

        for cid in G_ORDER:
            for action in actions(cid):
                self.assertFalse(action.startswith("systemctl restart "), (cid, action))
                self.assertFalse(action.startswith("systemctl start "), (cid, action))
                self.assertFalse(action.startswith("systemctl enable "), (cid, action))
                if "pm2 " in action:
                    self.assertNotIn("sudo", action, (cid, action))

        ops = actions("ops-token")
        self.assertIn("sudo -n systemctl start headless-autopilot.service", ops)
        self.assertTrue(any("systemctl show -p Result --value headless-autopilot.service" in a and "= success" in a for a in ops))
        self.assertFalse(any("systemctl is-active --quiet headless-autopilot.service" in a for a in ops))

        internal = actions("platform-internal-token")
        self.assertIn("sudo -n systemctl start headless-collector.service", internal)
        self.assertTrue(any("systemctl show -p Result --value headless-collector.service" in a and "= success" in a for a in internal))
        self.assertFalse(any("systemctl is-active --quiet headless-collector.service" in a for a in internal))

        sandbox = actions("sandbox-token")
        self.assertIn("sudo -n systemctl restart headless-platform-api.service", sandbox)
        self.assertFalse(any(a.startswith("systemctl restart headless-platform-api.service") for a in sandbox))

        for cid in ("editorial-platform-token", "evidence-provider-token-editorial", "gateway-editorial-token"):
            rot_actions = [
                a for a in actions(cid)
                if not a.startswith("manual:") and "editorial" in a and "restart" in a
            ]
            self.assertTrue(rot_actions, cid)
            for action in rot_actions:
                self.assertEqual(action, "/home/admin/hp-credential-registry/bin/restart-editorial-guarded", (cid, action))


class RolloutDryRunTest(unittest.TestCase):
    def run_script(self, *args, env=None):
        full = os.environ.copy()
        full.setdefault("ROLLOUT_DASHBOARD_UNSPLASH_KEY", "fixture-value-never-print")
        if env:
            full.update(env)
        return subprocess.run(["bash", ROLLOUT, *args], capture_output=True, text=True, env=full)

    def test_default_is_dry_run_and_prints_full_ordered_plan(self):
        proc = self.run_script()
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertIn("dry-run: no values read", proc.stdout)
        self.assertIn("ba88b39e3bf346f0b2c4ebd4155a195d", proc.stdout)
        order = G_ORDER + V_ORDER
        positions = [proc.stdout.index(f"] {cid} ") for cid in order]
        self.assertEqual(positions, sorted(positions))
        self.assertIn("After the first headless-platform deploy, delete obsolete classic Worker secrets EDITORIAL_URL, EVIDENCE_PROVIDER_URL", proc.stdout)
        for cid in ("editorial-url", "evidence-provider-url", "operator-password-hash", "site-signing-jwk", "github-code-token"):
            self.assertNotIn(f"] {cid} ", proc.stdout)
        self.assertIn("ROLLOUT_DASHBOARD_UNSPLASH_KEY", proc.stdout)
        self.assertIn("ROLLOUT_STRIPE_WEBHOOK_SECRET", proc.stdout)
        self.assertIn("ROLLOUT_STRIPE_SECRET_KEY", proc.stdout)
        self.assertNotIn("fixture-value-never-print", proc.stdout + proc.stderr)
        self.assertIn("move from host home /SOCIAL/configs/cloudflare-sites.env:CLOUDFLARE_SITES_TOKEN", proc.stdout)
        self.assertIn("SITE_TOKEN_KEY_STORE", proc.stdout)
        self.assertIn("/api/ops/reseal-site-secrets", proc.stdout)
        self.assertIn("window:", proc.stdout)

    def test_v_items_are_all_at_end_of_order(self):
        proc = self.run_script()
        self.assertEqual(proc.returncode, 0, proc.stderr)
        all_positions = {cid: proc.stdout.index(f"] {cid} ") for cid in G_ORDER + V_ORDER}
        self.assertLess(max(all_positions[cid] for cid in G_ORDER), min(all_positions[cid] for cid in V_ORDER))

    def test_g_only_selection_dry_run_does_not_include_v_items(self):
        proc = self.run_script("--only", ",".join(G_ORDER))
        self.assertEqual(proc.returncode, 0, proc.stderr)
        for cid in G_ORDER:
            self.assertIn(f"] {cid} ", proc.stdout)
        for cid in V_ORDER:
            self.assertNotIn(f"] {cid} ", proc.stdout)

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
        self.secret_values = {}
        self.reseal_calls = []
        self.reseal_report = None
        self.reseal_status = 200
        self.login_gets = 0
        self.login_accepts = []
        self.subdomain_calls = []
        self.build_calls = []
        outer = self

        class Handler(BaseHTTPRequestHandler):
            def _serve(self, method):
                length = int(self.headers.get("content-length") or 0)
                raw = self.rfile.read(length) if length else b""
                body = json.loads(raw.decode("utf-8")) if raw else None
                path = self.path.split("?", 1)[0]
                prefix = f"/accounts/{outer.account}"
                base = f"/secrets_store/stores/{outer.store}/secrets"
                if path == "/login" and method == "GET":
                    outer.login_gets += 1
                    outer.login_accepts.append(self.headers.get("accept"))
                    status, payload = 200, {"ok": True}
                elif path == "/api/ops/reseal-site-secrets":
                    apply = isinstance(body, dict) and body.get("apply") is True
                    outer.reseal_calls.append({"apply": apply, "auth": self.headers.get("authorization")})
                    status = outer.reseal_status
                    if outer.reseal_report is not None:
                        payload = outer.reseal_report(apply)
                    else:
                        payload = {
                            "dryRun": not apply,
                            "sites": {"total": 2, "current": 2 if apply else 0, "old": 0 if apply else 2,
                                      "unreadable": 0, "resealed": 2 if apply else 0, "conflicts": 0},
                            "siteConnections": {"total": 1, "current": 1 if apply else 0, "old": 0 if apply else 1,
                                                "unreadable": 0, "resealed": 1 if apply else 0, "conflicts": 0},
                            "oldKey": 0 if apply else 3,
                            "unreadable": 0,
                        }
                    payload = {"success": status == 200, "result": payload} if status != 200 else payload
                elif not path.startswith(prefix):
                    status, payload = 404, {"success": False}
                else:
                    p = path[len(prefix):]
                    if p == "/workers/scripts/headless-platform/subdomain" and method == "POST":
                        outer.subdomain_calls.append(body)
                        status, payload = 200, {"success": True, "result": {"enabled": True}}
                    elif p == base and method == "GET":
                        records = [{k: v for k, v in rec.items() if k != "value"} for rec in outer.secrets]
                        status, payload = 200, {"success": True, "result": records,
                                                "result_info": {"page": 1, "per_page": 100,
                                                                "count": len(records),
                                                                "total_count": len(records)}}
                    elif p == base and method == "POST":
                        items = body if isinstance(body, list) else []
                        result = []
                        for item in items:
                            name = item.get("name")
                            rec = {"id": f"sec-{len(outer.secrets) + 1}", "name": name, "scopes": item.get("scopes")}
                            outer.secrets.append(rec)
                            outer.secret_values[name] = item.get("value")
                            result.append(rec)
                        status, payload = 200, {"success": True, "result": result}
                    elif method == "PATCH" and p.startswith(base + "/"):
                        secret_id = p.rsplit("/", 1)[1]
                        rec = next((r for r in outer.secrets if r["id"] == secret_id), None)
                        if rec is None:
                            status, payload = 404, {"success": False}
                        else:
                            rec["scopes"] = (body or {}).get("scopes", rec.get("scopes"))
                            outer.secret_values[rec["name"]] = (body or {}).get("value")
                            status, payload = 200, {"success": True, "result": rec}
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
            def do_PATCH(self): self._serve("PATCH")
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
  "vars": { "AI_GATEWAY_URL": "https://gateway.example", "EDITORIAL_URL": "https://editorial.example", "EVIDENCE_PROVIDER_URL": "https://evidence.example" }
}
''')
        self.build_record = os.path.join(self.base, "build-record.log")
        self.fake_build = os.path.join(self.base, "fake-build")
        with open(self.fake_build, "w", encoding="utf-8") as fh:
            fh.write(
                "#!/usr/bin/env python3\n"
                "import json, os, sys\n"
                f"open({self.build_record!r}, 'a').write(json.dumps({{'cwd': os.getcwd(), 'argv': sys.argv[1:]}}) + '\\n')\n"
            )
        os.chmod(self.fake_build, 0o755)
        self.record = os.path.join(self.base, "wrangler-record.jsonl")
        self.fake_wrangler = os.path.join(self.base, "fake-wrangler")
        with open(self.fake_wrangler, "w", encoding="utf-8") as fh:
            fh.write(
                "#!/usr/bin/env python3\n"
                "import json, os, sys\n"
                "argv = sys.argv[1:]\n"
                "absent = [s for s in os.environ.get('FAKE_WRANGLER_ABSENT', '').split(',') if s]\n"
                "if argv[:2] == ['secret', 'delete'] and len(argv) > 2 and argv[2] in absent:\n"
                "    print('secret not found', file=sys.stderr)\n"
                "    raise SystemExit(1)\n"
                "if argv[:2] == ['secret', 'list']:\n"
                "    print('[]')\n"
                "    raise SystemExit(0)\n"
                "config = None\n"
                "if '--config' in argv:\n"
                "    path = os.path.join(os.getcwd(), argv[argv.index('--config') + 1])\n"
                "    try:\n"
                "        config = json.load(open(path, encoding='utf-8'))\n"
                "    except Exception:\n"
                "        config = None\n"
                f"open({self.record!r}, 'a').write(json.dumps({{'argv': argv, 'cwd': os.getcwd(), 'config': config}}) + '\\n')\n"
            )
        os.chmod(self.fake_wrangler, 0o755)

    def tearDown(self):
        self.tmp.cleanup()

    def run_apply(self, *args, env=None):
        full = os.environ.copy()
        full.update({
            "CLOUDFLARE_ENV_FILE": self.cf_env,
            "CLOUDFLARE_API_BASE": self.base_url,
            "SECRETS_STORE_ID": self.store,
            "CLOUDFLARE_ACCOUNT_ID": self.account,
            "CLOUDFLARE_SANDBOX_TOKEN": "fixture-token",
            "HEADLESS_PLATFORM_DIR": self.worker_dir,
            "WRANGLER_CMD": self.fake_wrangler,
            "PLATFORM_BASE_URL": self.base_url,
            "ROLLOUT_STATE_DIR": os.path.join(self.base, "rollout-state"),
            "ROLLOUT_DASHBOARD_BUILD_CMD": self.fake_build,
        })
        if env:
            full.update(env)
        return subprocess.run(["bash", ROLLOUT, "--apply", *args], capture_output=True, text=True, env=full)

    def calls(self):
        return [json.loads(line) for line in open(self.record, encoding="utf-8") if line.strip()]

    def deletes(self):
        return [c["argv"][2] for c in self.calls() if c["argv"][:2] == ["secret", "delete"]]

    def test_apply_writes_store_deploys_with_binding_then_deletes_old_and_url_secrets(self):
        proc = self.run_apply("--only", "session-secret")
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertEqual([s["name"] for s in self.secrets], ["session-secret"])
        produced = self.secret_values["session-secret"]
        self.assertNotIn(produced, proc.stdout + proc.stderr)
        deploy = next(c for c in self.calls() if c["argv"][0] == "deploy")
        self.assertEqual(deploy["cwd"], self.worker_dir)
        bindings = deploy["config"]["secrets_store_secrets"]
        self.assertIn({"binding": "SESSION_SECRET", "store_id": self.store, "secret_name": "session-secret"}, bindings)
        self.assertEqual(deploy["config"]["vars"]["EDITORIAL_URL"], "https://editorial.example")
        self.assertIn("SESSION_SECRET", self.deletes())
        self.assertIn("EDITORIAL_URL", self.deletes())
        self.assertIn("EVIDENCE_PROVIDER_URL", self.deletes())
        self.assertFalse(any(name.startswith(".rollout-wrangler-") for name in os.listdir(os.path.join(self.worker_dir, "apps", "web"))))

    def test_apply_move_copies_host_home_value_to_store_without_printing(self):
        fixture_host = os.path.join(self.base, "cloudflare-sites.env")
        fixture_value = "fixture-sites-token-never-print"
        with open(fixture_host, "w", encoding="utf-8") as fh:
            fh.write(f"CLOUDFLARE_ACCOUNT_ID=fixture\nCLOUDFLARE_SITES_TOKEN={fixture_value}\n")
        os.chmod(fixture_host, 0o600)
        registry = os.path.join(self.base, "credentials.yaml")
        source = open(os.path.join(ROOT, "ops", "credentials.yaml"), encoding="utf-8").read()
        text = source.replace("/SOCIAL/configs/cloudflare-sites.env", fixture_host)
        with open(registry, "w", encoding="utf-8") as fh:
            fh.write(text)
        proc = self.run_apply("--only", "cloudflare-sites-token", env={"CREDENTIALS_REGISTRY": registry})
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertEqual(self.secret_values["cloudflare-sites-token"], fixture_value)
        self.assertIn("CLOUDFLARE_SITES_TOKEN", self.deletes())
        self.assertNotIn(fixture_value, proc.stdout + proc.stderr)

    def test_apply_site_token_key_reseal_reports_zero_before_deleting_old_secret(self):
        proc = self.run_apply("--only", "site-token-key", env={"ROLLOUT_OPS_TOKEN": "fixture-ops-token"})
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertEqual([s["name"] for s in self.secrets], ["site-token-key"])
        produced = self.secret_values["site-token-key"]
        self.assertNotIn(produced, proc.stdout + proc.stderr)
        self.assertEqual([c["apply"] for c in self.reseal_calls], [False, True])
        self.assertTrue(all(c["auth"] == "Bearer fixture-ops-token" for c in self.reseal_calls))
        deploy = next(c for c in self.calls() if c["argv"][0] == "deploy")
        bindings = deploy["config"]["secrets_store_secrets"]
        self.assertIn({"binding": "SITE_TOKEN_KEY_STORE", "store_id": self.store, "secret_name": "site-token-key"}, bindings)
        self.assertIn("SITE_TOKEN_KEY", self.deletes())
        self.assertIn("reseal apply:", proc.stdout)

    def test_apply_site_token_key_keeps_old_secret_when_oldkey_remains(self):
        def reports(apply):
            return {
                "dryRun": not apply,
                "sites": {"total": 1, "current": 0 if not apply else 1, "old": 1 if not apply else 1,
                          "unreadable": 0, "resealed": 0, "conflicts": 1},
                "siteConnections": {"total": 0, "current": 0, "old": 0, "unreadable": 0,
                                    "resealed": 0, "conflicts": 0},
                "oldKey": 1 if apply else 1,
                "unreadable": 0,
            }
        self.reseal_report = reports
        proc = self.run_apply("--only", "site-token-key", env={"ROLLOUT_OPS_TOKEN": "fixture-ops-token"})
        self.assertEqual(proc.returncode, 1)
        self.assertIn("oldKey=1", proc.stderr)
        self.assertNotIn("SITE_TOKEN_KEY", self.deletes())
        self.assertNotIn("fixture-ops-token", proc.stdout + proc.stderr)
        state_path = os.path.join(self.base, "rollout-state", "site-token-key.new")
        self.assertTrue(os.path.exists(state_path))
        self.assertEqual(stat.S_IMODE(os.stat(state_path).st_mode), 0o600)
        self.assertEqual(open(state_path, encoding="utf-8").read(), self.secret_values["site-token-key"])
        self.assertIn("ROLLBACK NOTE site-token-key", proc.stderr)
        self.assertIn("homes written before failure", proc.stderr)
        self.assertIn("secrets-store:site-token-key@workers", proc.stderr)
        self.assertIn("worker:headless-platform", proc.stderr)
        self.assertIn(state_path, proc.stderr)
        self.assertNotIn(self.secret_values["site-token-key"], proc.stdout + proc.stderr)

    def test_two_dashboard_deploys_build_once_reenable_workers_dev_and_check_login(self):
        fixture_host = os.path.join(self.base, "cloudflare-sites.env")
        fixture_value = "fixture-sites-token-never-print"
        with open(fixture_host, "w", encoding="utf-8") as fh:
            fh.write(f"CLOUDFLARE_ACCOUNT_ID=fixture\nCLOUDFLARE_SITES_TOKEN={fixture_value}\n")
        os.chmod(fixture_host, 0o600)
        registry = os.path.join(self.base, "credentials.yaml")
        source = open(os.path.join(ROOT, "ops", "credentials.yaml"), encoding="utf-8").read()
        with open(registry, "w", encoding="utf-8") as fh:
            fh.write(source.replace("/SOCIAL/configs/cloudflare-sites.env", fixture_host))
        proc = self.run_apply(
            "--only", "session-secret,cloudflare-sites-token",
            env={"CREDENTIALS_REGISTRY": registry},
        )
        self.assertEqual(proc.returncode, 0, proc.stderr)
        builds = [json.loads(line) for line in open(self.build_record, encoding="utf-8") if line.strip()]
        self.assertEqual(len(builds), 1)
        self.assertEqual(builds[0]["cwd"], os.path.join(self.worker_dir, "apps", "web"))
        deploys = [c for c in self.calls() if c["argv"][0] == "deploy"]
        self.assertEqual(len(deploys), 2)
        for deploy in deploys:
            self.assertEqual(deploy["cwd"], self.worker_dir)
            self.assertIn("--config", deploy["argv"])
            self.assertTrue(deploy["argv"][deploy["argv"].index("--config") + 1].startswith("apps/web/.rollout-wrangler-"))
        self.assertEqual(self.subdomain_calls, [{"enabled": True}, {"enabled": True}])
        self.assertEqual(self.login_gets, 2)
        self.assertTrue(self.login_accepts)
        self.assertTrue(all(a and "text/html" not in a for a in self.login_accepts))
        state_dir = os.path.join(self.base, "rollout-state")
        self.assertEqual([f for f in os.listdir(state_dir) if f.endswith(".new")], [])
        self.assertNotIn(fixture_value, proc.stdout + proc.stderr)

    def test_obsolete_url_secret_already_removed_by_var_deploy_is_not_a_failure(self):
        proc = self.run_apply(
            "--only", "session-secret",
            env={"FAKE_WRANGLER_ABSENT": "EDITORIAL_URL,EVIDENCE_PROVIDER_URL"},
        )
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertIn("obsolete classic Worker secret headless-platform:EDITORIAL_URL already absent", proc.stdout)
        self.assertIn("obsolete classic Worker secret headless-platform:EVIDENCE_PROVIDER_URL already absent", proc.stdout)
        self.assertIn("SESSION_SECRET", self.deletes())

    def test_verify_hook_failure_keeps_classic_and_state_with_rollback_note(self):
        hook_log = os.path.join(self.base, "hook.log")
        hook = os.path.join(self.base, "verify-hook")
        with open(hook, "w", encoding="utf-8") as fh:
            fh.write(
                "#!/usr/bin/env python3\n"
                "import sys\n"
                f"open({hook_log!r}, 'a').write(sys.argv[1] + '\\n')\n"
                "raise SystemExit(1)\n"
            )
        os.chmod(hook, 0o755)
        proc = self.run_apply("--only", "session-secret", env={"ROLLOUT_VERIFY_HOOK": hook})
        self.assertEqual(proc.returncode, 1)
        self.assertEqual(open(hook_log, encoding="utf-8").read().strip(), "session-secret")
        self.assertEqual(self.deletes(), [])
        state_path = os.path.join(self.base, "rollout-state", "session-secret.new")
        self.assertTrue(os.path.exists(state_path))
        self.assertEqual(stat.S_IMODE(os.stat(state_path).st_mode), 0o600)
        produced = self.secret_values["session-secret"]
        self.assertEqual(open(state_path, encoding="utf-8").read(), produced)
        self.assertIn("FAILED session-secret", proc.stderr)
        self.assertIn("ROLLBACK NOTE session-secret", proc.stderr)
        self.assertIn(state_path, proc.stderr)
        self.assertIn("homes written before failure", proc.stderr)
        self.assertIn("secrets-store:session-secret@workers", proc.stderr)
        self.assertIn("worker:headless-platform", proc.stderr)
        self.assertNotIn(produced, proc.stdout + proc.stderr)

    def test_verify_hook_success_runs_before_delete_and_clears_state(self):
        hook_log = os.path.join(self.base, "hook-ok.log")
        hook = os.path.join(self.base, "verify-hook-ok")
        with open(hook, "w", encoding="utf-8") as fh:
            fh.write(
                "#!/usr/bin/env python3\n"
                "import sys\n"
                f"open({hook_log!r}, 'a').write(sys.argv[1] + '\\n')\n"
            )
        os.chmod(hook, 0o755)
        proc = self.run_apply("--only", "session-secret", env={"ROLLOUT_VERIFY_HOOK": hook})
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertEqual(open(hook_log, encoding="utf-8").read().strip(), "session-secret")
        self.assertIn("SESSION_SECRET", self.deletes())
        self.assertEqual(
            [f for f in os.listdir(os.path.join(self.base, "rollout-state")) if f.endswith(".new")], []
        )


if __name__ == "__main__":
    unittest.main()
