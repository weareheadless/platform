import os
import re
import stat
import subprocess
import tempfile
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
SCRIPT = os.path.join(ROOT, "bin", "rotate")


class RotateTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.base = self.tmp.name
        self.env_file = os.path.join(self.base, "sample.env")
        with open(self.env_file, "w", encoding="utf-8") as fh:
            fh.write("# comment stays\nSAMPLE_TOKEN=old-fake-value\nOTHER=keep\n")
        os.chmod(self.env_file, 0o640)
        self.registry = os.path.join(self.base, "credentials.yaml")
        self.write_registry(
            f"      - {self.env_file}:SAMPLE_TOKEN",
            method="generate",
            extra_restart='        - "true"',
            extra_verify='        - "true"',
        )

    def tearDown(self):
        self.tmp.cleanup()

    def write_registry(self, home_line, method="generate", runbook=None,
                       extra_restart="", extra_verify="", status="active", homes=None):
        lines = [
            "credentials:",
            "  - id: sample-token",
            "    names:",
            "      - consumer: sample",
            "        name: SAMPLE_TOKEN",
            "    class: platform",
            "    issuer: test",
            "    verifiers:",
            "      - test",
            "    homes:",
        ]
        if homes is not None:
            for h in homes:
                lines.append(f"      - {h}")
        else:
            lines.append(home_line)
        lines += [
            "    consumers:",
            "      - sample.service",
            "    rotation:",
            f"      method: {method}",
        ]
        if runbook:
            lines.append(f"      runbook: \"{runbook}\"")
        if extra_restart:
            lines.append("      restart:")
            lines.append(extra_restart)
        else:
            lines.append("      restart: []")
        if extra_verify:
            lines.append("      verify:")
            lines.append(extra_verify)
        else:
            lines.append("      verify: []")
        lines += [
            f"    status: {status}",
            '    notes: "fixture"',
            "",
        ]
        with open(self.registry, "w", encoding="utf-8") as fh:
            fh.write("\n".join(lines))

    def run_rotate(self, *args, env=None):
        full_env = os.environ.copy()
        if env:
            full_env.update(env)
        return subprocess.run(
            [SCRIPT, "sample-token", "--registry", self.registry, *args],
            capture_output=True, text=True, env=full_env,
        )

    def read_value(self):
        text = open(self.env_file, encoding="utf-8").read()
        m = re.search(r"^SAMPLE_TOKEN=(.*)$", text, re.M)
        return m.group(1)

    def test_default_is_dry_run_and_prints_plan(self):
        before = open(self.env_file, encoding="utf-8").read()
        proc = self.run_rotate("--dry-run")
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertIn("credential: sample-token", proc.stdout)
        self.assertIn("homes to write:", proc.stdout)
        self.assertIn(f"{self.env_file}:SAMPLE_TOKEN", proc.stdout)
        self.assertIn("restart/redeploy order:", proc.stdout)
        self.assertIn("1. true", proc.stdout)
        self.assertIn("verifications:", proc.stdout)
        self.assertIn("dry-run", proc.stdout)
        self.assertEqual(open(self.env_file, encoding="utf-8").read(), before)

        # no flags at all is also dry-run
        proc2 = self.run_rotate()
        self.assertEqual(proc2.returncode, 0)
        self.assertEqual(open(self.env_file, encoding="utf-8").read(), before)

    def test_apply_rewrites_env_file_atomically_and_preserves(self):
        proc = self.run_rotate("--apply")
        self.assertEqual(proc.returncode, 0, proc.stderr)
        new_value = self.read_value()
        self.assertNotEqual(new_value, "old-fake-value")
        self.assertTrue(len(new_value) >= 16)
        self.assertNotIn(new_value, proc.stdout + proc.stderr)
        self.assertNotIn("old-fake-value", proc.stdout + proc.stderr)
        text = open(self.env_file, encoding="utf-8").read()
        self.assertIn("# comment stays\n", text)
        self.assertIn("OTHER=keep\n", text)
        self.assertEqual(stat.S_IMODE(os.stat(self.env_file).st_mode), 0o640)
        self.assertIn(f"rotated sample-token", proc.stdout)
        # no temp files left behind
        self.assertEqual([f for f in os.listdir(self.base) if f.startswith(".rotate-")], [])

    def test_worker_home_plan(self):
        self.write_registry(None, homes=["worker:fake-worker:SAMPLE_SECRET"])
        proc = self.run_rotate("--dry-run")
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertIn("worker:fake-worker:SAMPLE_SECRET", proc.stdout)

    def test_worker_home_writer_uses_stdin_not_argv(self):
        # Fake wrangler records argv and a fingerprint of stdin (never the value itself).
        rec = os.path.join(self.base, "wrangler-record")
        fake = os.path.join(self.base, "fake-wrangler")
        with open(fake, "w", encoding="utf-8") as fh:
            fh.write(
                "#!/usr/bin/env python3\n"
                "import hashlib, json, sys\n"
                "data = sys.stdin.buffer.read()\n"
                f"open({rec!r}, 'w').write(json.dumps({{'argv': sys.argv[1:], 'sha': hashlib.sha256(data.strip()).hexdigest()}}))\n"
            )
        os.chmod(fake, 0o755)
        self.write_registry(None, homes=["worker:fake-worker:SAMPLE_SECRET"])
        proc = self.run_rotate("--apply", env={"WRANGLER_CMD": fake})
        self.assertEqual(proc.returncode, 0, proc.stderr)
        import json, hashlib
        got = json.load(open(rec))
        self.assertEqual(got["argv"], ["secret", "put", "SAMPLE_SECRET", "--name", "fake-worker"])
        # value is printed only as its fingerprint, never raw
        m = re.search(r"rotated sample-token \(sha256:([0-9a-f]{8})\)", proc.stdout)
        self.assertIsNotNone(m)
        self.assertEqual(got["sha"][:8], m.group(1))

    def test_worker_home_carries_workdir_and_config(self):
        rec = os.path.join(self.base, "wrangler-record2")
        fake = os.path.join(self.base, "fake-wrangler2")
        with open(fake, "w", encoding="utf-8") as fh:
            fh.write(
                "#!/usr/bin/env python3\n"
                "import json, os, sys\n"
                f"open({rec!r}, 'w').write(json.dumps({{'argv': sys.argv[1:], 'cwd': os.getcwd()}}))\n"
            )
        os.chmod(fake, 0o755)
        workdir = os.path.join(self.base, "work")
        os.makedirs(workdir)
        self.write_registry(None, homes=[f"worker:fake-worker:SAMPLE_SECRET@{workdir}#wrangler.jsonc"])
        proc = self.run_rotate("--apply", env={"WRANGLER_CMD": fake})
        self.assertEqual(proc.returncode, 0, proc.stderr)
        import json
        got = json.load(open(rec))
        self.assertEqual(got["argv"], ["secret", "put", "SAMPLE_SECRET", "--name", "fake-worker", "--config", "wrangler.jsonc"])
        self.assertEqual(got["cwd"], workdir)

    def test_phases_write_and_restart_in_order(self):
        second = os.path.join(self.base, "second.env")
        with open(second, "w", encoding="utf-8") as fh:
            fh.write("SECOND_TOKEN=old-fake\n")
        os.chmod(second, 0o600)
        order = os.path.join(self.base, "order.log")
        rec = os.path.join(self.base, "value.log")
        script = os.path.join(self.base, "record")
        with open(script, "w", encoding="utf-8") as fh:
            fh.write("#!/usr/bin/env python3\nimport sys\nopen(%r,'a').write(sys.argv[1]+'\\n')\n" % order)
        os.chmod(script, 0o755)
        lines = [
            "credentials:",
            "  - id: sample-token",
            "    names:",
            "      - consumer: sample",
            "        name: SAMPLE_TOKEN",
            "    class: platform",
            "    issuer: test",
            "    verifiers:",
            "      - test",
            "    homes:",
            f"      - {self.env_file}:SAMPLE_TOKEN",
            f"      - {second}:SECOND_TOKEN",
            "    consumers:",
            "      - sample.service",
            "    rotation:",
            "      method: generate",
            "      phases:",
            "        - homes:",
            f"            - {self.env_file}:SAMPLE_TOKEN",
            "          restart:",
            f'            - "{script} first"',
            "        - homes:",
            f"            - {second}:SECOND_TOKEN",
            "          restart:",
            f'            - "{script} second"',
            "    status: active",
            '    notes: "fixture"',
            "",
        ]
        with open(self.registry, "w", encoding="utf-8") as fh:
            fh.write("\n".join(lines))
        proc = self.run_rotate("--apply")
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertEqual(open(order).read().splitlines(), ["first", "second"])
        self.assertEqual(self.read_value(), open(second, encoding="utf-8").read().split("=", 1)[1].strip())

    def test_json_map_home_adds_alongside_old_and_removes_old(self):
        map_file = os.path.join(self.base, "editorial.env")
        holder = os.path.join(self.base, "holder.env")
        old_token = "old-editorial-map-token-0123456789abcdef"
        metadata = {
            "tenant": "sample",
            "tenants": ["*"],
            "scopes": ["read", "write"],
            "actor": "sample-actor",
        }
        import json
        with open(map_file, "w", encoding="utf-8") as fh:
            fh.write("OTHER_MAP=keep\n")
            fh.write("EDITORIAL_TOKENS=" + json.dumps({old_token: metadata}, separators=(",", ":")) + "\n")
        os.chmod(map_file, 0o600)
        with open(holder, "w", encoding="utf-8") as fh:
            fh.write("EDITORIAL_TOKEN=old-holder-value-0123456789\n")
        os.chmod(holder, 0o600)
        lines = [
            "credentials:",
            "  - id: sample-token",
            "    names:",
            "      - consumer: sample",
            "        name: EDITORIAL_TOKEN",
            "    class: platform",
            "    issuer: test",
            "    verifiers:",
            "      - test",
            "    homes:",
            f"      - {map_file}:EDITORIAL_TOKENS#actor=sample-actor",
            f"      - {holder}:EDITORIAL_TOKEN",
            "    consumers:",
            "      - sample.service",
            "    rotation:",
            "      method: generate",
            "      phases:",
            "        - homes:",
            f"            - {map_file}:EDITORIAL_TOKENS#actor=sample-actor",
            "        - homes:",
            f"            - {holder}:EDITORIAL_TOKEN",
            "        - remove:",
            f"            - {map_file}:EDITORIAL_TOKENS#actor=sample-actor",
            "    status: active",
            '    notes: "fixture"',
            "",
        ]
        with open(self.registry, "w", encoding="utf-8") as fh:
            fh.write("\n".join(lines))
        proc = self.run_rotate("--apply")
        self.assertEqual(proc.returncode, 0, proc.stderr)
        with open(map_file, encoding="utf-8") as fh:
            map_text = fh.read()
        self.assertIn("OTHER_MAP=keep\n", map_text)
        obj = json.loads(map_text.split("EDITORIAL_TOKENS=", 1)[1].strip())
        self.assertEqual(len(obj), 1)
        new_token = next(iter(obj))
        self.assertNotEqual(new_token, old_token)
        self.assertEqual(obj[new_token], metadata)
        with open(holder, encoding="utf-8") as fh:
            holder_value = fh.read().split("=", 1)[1].strip()
        self.assertEqual(holder_value, new_token)
        self.assertNotIn(new_token, proc.stdout + proc.stderr)
        self.assertNotIn(old_token, proc.stdout + proc.stderr)

    def test_worker_home_can_select_token_env_without_printing_values(self):
        import hashlib, json
        rec = os.path.join(self.base, "wrangler-env-record")
        fake = os.path.join(self.base, "fake-wrangler-env")
        with open(fake, "w", encoding="utf-8") as fh:
            fh.write(
                "#!/usr/bin/env python3\n"
                "import hashlib, json, os, sys\n"
                "data = sys.stdin.buffer.read()\n"
                f"open({rec!r}, 'w').write(json.dumps({{'sha': hashlib.sha256(data.strip()).hexdigest(), 'token_sha': hashlib.sha256(os.environ.get('CLOUDFLARE_API_TOKEN','').encode()).hexdigest()}}))\n"
            )
        os.chmod(fake, 0o755)
        cf_env = os.path.join(self.base, "cloudflare.env")
        with open(cf_env, "w", encoding="utf-8") as fh:
            fh.write("CLOUDFLARE_API_TOKEN=main-fixture-token-not-real\nCLOUDFLARE_SANDBOX_TOKEN=sandbox-fixture-token-not-real\n")
        os.chmod(cf_env, 0o600)
        workdir = os.path.join(self.base, "sandbox")
        os.makedirs(workdir)
        self.write_registry(
            None,
            homes=["worker:fake-worker:SAMPLE_SECRET@%s#wrangler.sandbox.jsonc?token_env=CLOUDFLARE_SANDBOX_TOKEN" % workdir],
        )
        proc = self.run_rotate("--apply", env={"WRANGLER_CMD": fake, "CLOUDFLARE_ENV_FILE": cf_env})
        self.assertEqual(proc.returncode, 0, proc.stderr)
        with open(rec, encoding="utf-8") as fh:
            got = json.load(fh)
        self.assertEqual(
            got["token_sha"],
            hashlib.sha256(b"sandbox-fixture-token-not-real").hexdigest(),
        )
        m = re.search(r"rotated sample-token \(sha256:([0-9a-f]{8})\)", proc.stdout)
        self.assertIsNotNone(m)
        self.assertEqual(got["sha"][:8], m.group(1))

    def test_issuer_and_runbook_refused_with_runbook_text(self):
        self.write_registry(
            f"      - {self.env_file}:SAMPLE_TOKEN",
            method="runbook",
            runbook="do the manual thing carefully",
        )
        before = open(self.env_file, encoding="utf-8").read()
        proc = self.run_rotate("--apply")
        self.assertEqual(proc.returncode, 2)
        self.assertIn("REFUSED", proc.stdout)
        self.assertIn("do the manual thing carefully", proc.stdout)
        self.assertEqual(open(self.env_file, encoding="utf-8").read(), before)

    def test_unknown_id_fails(self):
        proc = subprocess.run(
            [SCRIPT, "no-such-id", "--registry", self.registry],
            capture_output=True, text=True,
        )
        self.assertEqual(proc.returncode, 2)

    def test_apply_refuses_non_active(self):
        self.write_registry(
            f"      - {self.env_file}:SAMPLE_TOKEN",
            method="generate",
            status="retire",
        )
        before = open(self.env_file, encoding="utf-8").read()
        proc = self.run_rotate("--apply")
        self.assertEqual(proc.returncode, 2)
        self.assertIn("REFUSED", proc.stdout)
        self.assertEqual(open(self.env_file, encoding="utf-8").read(), before)


class SigningKeyRotateTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.base = self.tmp.name
        self.current_file = os.path.join(self.base, "current.env")
        self.previous_file = os.path.join(self.base, "previous.env")
        self.registry = os.path.join(self.base, "credentials.yaml")
        for path in (self.current_file, self.previous_file):
            with open(path, "w", encoding="utf-8") as fh:
                fh.write("PLACEHOLDER=1\n")
            os.chmod(path, 0o600)

    def tearDown(self):
        self.tmp.cleanup()

    @staticmethod
    def _b64(value):
        import base64
        return base64.urlsafe_b64encode(int(value).to_bytes(32, "big")).rstrip(b"=").decode("ascii")

    def make_jwk(self, kid):
        from cryptography.hazmat.primitives.asymmetric import ec
        key = ec.generate_private_key(ec.SECP256R1())
        nums = key.private_numbers()
        return {
            "kty": "EC",
            "crv": "P-256",
            "kid": kid,
            "x": self._b64(nums.public_numbers.x),
            "y": self._b64(nums.public_numbers.y),
            "d": self._b64(nums.private_value),
            "alg": "ES256",
            "use": "sig",
        }

    @staticmethod
    def public(jwk):
        return {k: jwk[k] for k in ("kty", "crv", "kid", "x", "y")}

    def write_signing_registry(self, jwks_url, homes=None, previous_home=None, extra=""):
        homes = homes or [f"{self.current_file}:TENANT_ASSERTION_JWK"]
        previous_home = previous_home or f"{self.previous_file}:TENANT_ASSERTION_JWK_PREVIOUS"
        lines = [
            "credentials:",
            "  - id: sample-signing-key",
            "    names:",
            "      - consumer: sample",
            "        name: TENANT_ASSERTION_JWK",
            "    class: signing",
            "    issuer: test",
            "    verifiers:",
            "      - test",
            "    homes:",
        ]
        for home in homes:
            lines.append(f"      - {home}")
        lines += [
            "    consumers:",
            "      - sample.service",
            "    rotation:",
            "      method: signing-key",
            f'      jwks_url: "{jwks_url}"',
            "      kid_prefix: ta",
            f"      previous_home: {previous_home}",
            "      restart: []",
            "      verify: []",
        ]
        lines.append(extra)
        lines += [
            "    status: active",
            '    notes: "fixture"',
            "",
        ]
        with open(self.registry, "w", encoding="utf-8") as fh:
            fh.write("\n".join(lines))

    def serve_jwks(self, keys):
        import json, threading
        from http.server import BaseHTTPRequestHandler, HTTPServer

        payload = json.dumps({"keys": keys}).encode("utf-8")

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):
                self.send_response(200)
                self.send_header("content-type", "application/json")
                self.send_header("content-length", str(len(payload)))
                self.end_headers()
                self.wfile.write(payload)

            def log_message(self, *args):
                pass

        server = HTTPServer(("127.0.0.1", 0), Handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(server.shutdown)
        self.addCleanup(server.server_close)
        return f"http://127.0.0.1:{server.server_address[1]}/jwks.json"

    def parse_env(self, path, key):
        import json, re
        text = open(path, encoding="utf-8").read()
        m = re.search(r"^" + re.escape(key) + r"=(.*)$", text, re.M)
        self.assertIsNotNone(m)
        return json.loads(m.group(1))

    def run_signing(self, *args, env=None):
        full_env = os.environ.copy()
        if env:
            full_env.update(env)
        return subprocess.run(
            [SCRIPT, "sample-signing-key", "--registry", self.registry, *args],
            capture_output=True, text=True, env=full_env,
        )

    def test_signing_key_dry_run_prints_plan_without_writing_or_fetching(self):
        self.write_signing_registry("http://127.0.0.1:9/not-read-in-dry-run")
        with open(self.current_file, "a", encoding="utf-8") as fh:
            fh.write("TENANT_ASSERTION_JWK=" + __import__("json").dumps(self.make_jwk("ta-2026-12-16")) + "\n")
        before_current = open(self.current_file, encoding="utf-8").read()
        before_previous = open(self.previous_file, encoding="utf-8").read()
        proc = self.run_signing("--dry-run")
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertIn("credential: sample-signing-key", proc.stdout)
        self.assertIn("method: signing-key", proc.stdout)
        self.assertIn("homes to write:", proc.stdout)
        self.assertIn(f"previous home: {self.previous_file}:TENANT_ASSERTION_JWK_PREVIOUS", proc.stdout)
        self.assertIn("dry-run", proc.stdout)
        self.assertEqual(open(self.current_file, encoding="utf-8").read(), before_current)
        self.assertEqual(open(self.previous_file, encoding="utf-8").read(), before_previous)

    def test_signing_key_apply_crafts_previous_pair_and_keeps_values_out_of_output(self):
        import datetime
        from cryptography.hazmat.primitives import hashes
        from cryptography.hazmat.primitives.asymmetric import ec, utils
        today = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%d")
        old = self.make_jwk(f"ta-{today}")
        with open(self.current_file, "a", encoding="utf-8") as fh:
            fh.write("TENANT_ASSERTION_JWK=" + __import__("json").dumps(old) + "\n")
        with open(self.previous_file, "a", encoding="utf-8") as fh:
            fh.write("TENANT_ASSERTION_JWK_PREVIOUS=old-previous-placeholder\n")
        url = self.serve_jwks([self.public(old)])
        self.write_signing_registry(url)
        proc = self.run_signing("--apply")
        self.assertEqual(proc.returncode, 0, proc.stderr)
        new = self.parse_env(self.current_file, "TENANT_ASSERTION_JWK")
        previous = self.parse_env(self.previous_file, "TENANT_ASSERTION_JWK_PREVIOUS")
        self.assertEqual(new["kid"], f"ta-{today}-b")
        self.assertEqual(new["kty"], "EC")
        self.assertEqual(new["crv"], "P-256")
        self.assertTrue(new["d"])
        self.assertNotEqual(new["x"], old["x"])
        self.assertNotEqual(new["y"], old["y"])
        self.assertEqual(previous, self.public(old))
        self.assertNotIn("d", previous)
        # the generated key is a usable P-256 private key
        def num(text):
            import base64
            return int.from_bytes(base64.urlsafe_b64decode(text + "=" * (-len(text) % 4)), "big")
        pub = ec.EllipticCurvePublicNumbers(num(new["x"]), num(new["y"]), ec.SECP256R1()).public_key()
        priv = ec.EllipticCurvePrivateNumbers(num(new["d"]), pub.public_numbers()).private_key()
        signature = priv.sign(b"assertion", ec.ECDSA(hashes.SHA256()))
        r, s = utils.decode_dss_signature(signature)
        pub.verify(utils.encode_dss_signature(r, s), b"assertion", ec.ECDSA(hashes.SHA256()))
        self.assertIn(f"rotated sample-signing-key signing key: ta-{today} -> ta-{today}-b", proc.stdout)
        for secret in (old["d"], new["d"]):
            self.assertNotIn(secret, proc.stdout + proc.stderr)

    def test_signing_key_worker_home_publishes_old_public_and_writes_previous_first(self):
        import datetime, json
        today = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%d")
        old = self.make_jwk(f"ta-{today}")
        rec = os.path.join(self.base, "wrangler-sign-record.jsonl")
        fake = os.path.join(self.base, "fake-wrangler-sign")
        with open(fake, "w", encoding="utf-8") as fh:
            fh.write(
                "#!/usr/bin/env python3\n"
                "import json, sys\n"
                "secret = sys.stdin.read().strip()\n"
                "obj = json.loads(secret)\n"
                f"with open({rec!r}, 'a', encoding='utf-8') as out:\n"
                "    out.write(json.dumps({'argv': sys.argv[1:], 'kid': obj.get('kid'), 'x': obj.get('x'), 'y': obj.get('y'), 'd': obj.get('d'), 'has_d': bool(obj.get('d'))}) + '\\n')\n"
            )
        os.chmod(fake, 0o755)
        url = self.serve_jwks([self.public(old)])
        self.write_signing_registry(
            url,
            homes=[f"worker:fake-signer:TENANT_ASSERTION_JWK@{self.base}#wrangler.jsonc"],
            previous_home=f"worker:fake-signer:TENANT_ASSERTION_JWK_PREVIOUS@{self.base}#wrangler.jsonc",
        )
        proc = self.run_signing("--apply", env={"WRANGLER_CMD": fake})
        self.assertEqual(proc.returncode, 0, proc.stderr)
        rows = [json.loads(line) for line in open(rec, encoding="utf-8") if line.strip()]
        self.assertEqual(len(rows), 2)
        self.assertEqual(rows[0]["argv"], ["secret", "put", "TENANT_ASSERTION_JWK_PREVIOUS", "--name", "fake-signer", "--config", "wrangler.jsonc"])
        self.assertEqual(rows[1]["argv"], ["secret", "put", "TENANT_ASSERTION_JWK", "--name", "fake-signer", "--config", "wrangler.jsonc"])
        self.assertEqual(rows[0]["kid"], old["kid"])
        self.assertEqual(rows[0]["x"], old["x"])
        self.assertEqual(rows[0]["y"], old["y"])
        self.assertIsNone(rows[0]["d"])
        self.assertFalse(rows[0]["has_d"])
        self.assertEqual(rows[1]["kid"], f"ta-{today}-b")
        self.assertNotEqual(rows[1]["x"], old["x"])
        for secret in (old["d"], rows[1]["d"]):
            self.assertNotIn(secret, proc.stdout + proc.stderr)

    def test_signing_key_refuses_missing_jwks_config(self):
        self.write_signing_registry("")
        proc = self.run_signing("--apply")
        self.assertEqual(proc.returncode, 2)
        self.assertIn("JWKS", proc.stderr)


class FakeCloudflare:
    """In-memory Cloudflare API mock; records only hashed values."""

    def __init__(self, account_id, store_id, gateway_id):
        self.account_id = account_id
        self.store_id = store_id
        self.gateway_id = gateway_id
        self.requests = []
        self.secrets = []
        self.provider_configs = []
        self.tokens = []
        self.new_token_id = "new-token-id-0123456789abcdef01"
        self.new_token_value = "new-fixture-token-value-0123456789abcdef"
        self.token_counter = 0

    @staticmethod
    def _sanitize(obj):
        import hashlib
        if isinstance(obj, dict):
            out = {}
            for key, val in obj.items():
                if key in ("value", "secret") and isinstance(val, str):
                    out[key + "_sha256"] = hashlib.sha256(val.encode()).hexdigest()
                else:
                    out[key] = FakeCloudflare._sanitize(val)
            return out
        if isinstance(obj, list):
            return [FakeCloudflare._sanitize(item) for item in obj]
        return obj

    def handle(self, method, raw_path, body):
        from urllib.parse import parse_qs, urlparse
        parsed = urlparse(raw_path)
        path = parsed.path
        query = parsed.query
        self.requests.append({
            "method": method,
            "path": path,
            "query": query,
            "body": self._sanitize(body),
        })
        prefix = f"/accounts/{self.account_id}"
        if not path.startswith(prefix):
            return 404, {"success": False, "errors": [{"message": "account"}]}
        p = path[len(prefix):]
        secrets_base = f"/secrets_store/stores/{self.store_id}/secrets"
        if p == secrets_base and method == "GET":
            return 200, {
                "success": True,
                "result": list(self.secrets),
                "result_info": {
                    "page": 1, "per_page": 100,
                    "count": len(self.secrets), "total_count": len(self.secrets),
                },
            }
        if p == secrets_base and method == "POST":
            items = body if isinstance(body, list) else []
            result = []
            for item in items:
                secret_id = f"sec-{len(self.secrets) + 1}"
                rec = {
                    "id": secret_id,
                    "name": item.get("name"),
                    "scopes": item.get("scopes"),
                }
                self.secrets.append(rec)
                result.append(rec)
            return 200, {"success": True, "result": result}
        if p.startswith(secrets_base + "/") and method == "PATCH":
            secret_id = p.rsplit("/", 1)[-1]
            for rec in self.secrets:
                if rec["id"] == secret_id:
                    if isinstance(body, dict) and "scopes" in body:
                        rec["scopes"] = body["scopes"]
                    return 200, {"success": True, "result": rec}
            return 404, {"success": False, "errors": [{"message": "not found"}]}
        providers_path = f"/ai-gateway/gateways/{self.gateway_id}/provider_configs"
        if p == providers_path and method == "GET":
            return 200, {
                "success": True,
                "result": list(self.provider_configs),
                "result_info": {
                    "page": 1, "per_page": 100,
                    "count": len(self.provider_configs),
                    "total_count": len(self.provider_configs),
                },
            }
        if p == providers_path and method == "POST":
            cfg = {
                "id": f"cfg-{len(self.provider_configs) + 1}",
                "gateway_id": self.gateway_id,
            }
            if isinstance(body, dict):
                cfg.update(body)
            self.provider_configs.append(cfg)
            return 200, {"success": True, "result": cfg}
        if p == "/tokens" and method == "GET":
            return 200, {
                "success": True,
                "result": list(self.tokens),
                "result_info": {
                    "page": 1, "per_page": 100,
                    "count": len(self.tokens), "total_count": len(self.tokens),
                },
            }
        if p == "/tokens" and method == "POST":
            self.token_counter += 1
            token_id = self.new_token_id
            if self.token_counter > 1:
                token_id = f"new-token-id-0123456789abcdef{self.token_counter:02d}"
            name = body.get("name") if isinstance(body, dict) else None
            self.tokens.append({"id": token_id, "name": name, "status": "active"})
            return 200, {
                "success": True,
                "result": {
                    "id": token_id,
                    "name": name,
                    "status": "active",
                    "value": self.new_token_value,
                },
            }
        if p.startswith("/tokens/") and method == "DELETE":
            token_id = p.rsplit("/", 1)[-1]
            self.tokens = [t for t in self.tokens if t.get("id") != token_id]
            return 200, {"success": True, "result": {"id": token_id}}
        return 404, {"success": False, "errors": [{"message": "unhandled"}]}


class CloudflareHomeTest(unittest.TestCase):
    def setUp(self):
        import json, threading
        from http.server import BaseHTTPRequestHandler, HTTPServer
        self.tmp = tempfile.TemporaryDirectory()
        self.base = self.tmp.name
        self.account_id = "acctfixture012345678901234567890"
        self.store_id = "storefixture"
        self.gateway_id = "weareheadless"
        self.app = FakeCloudflare(self.account_id, self.store_id, self.gateway_id)
        app = self.app

        class Handler(BaseHTTPRequestHandler):
            def _serve(self, method):
                length = int(self.headers.get("content-length") or 0)
                raw = self.rfile.read(length) if length else b""
                body = json.loads(raw.decode("utf-8")) if raw else None
                status, payload = app.handle(method, self.path, body)
                data = json.dumps(payload).encode("utf-8")
                self.send_response(status)
                self.send_header("content-type", "application/json")
                self.send_header("content-length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def do_GET(self):
                self._serve("GET")

            def do_POST(self):
                self._serve("POST")

            def do_PATCH(self):
                self._serve("PATCH")

            def do_DELETE(self):
                self._serve("DELETE")

            def log_message(self, *args):
                pass

        self.server = HTTPServer(("127.0.0.1", 0), Handler)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.addCleanup(self.server.shutdown)
        self.addCleanup(self.server.server_close)
        self.base_url = f"http://127.0.0.1:{self.server.server_address[1]}"
        self.cf_env = os.path.join(self.base, "cloudflare.env")
        with open(self.cf_env, "w", encoding="utf-8") as fh:
            fh.write(
                f"CLOUDFLARE_ACCOUNT_ID={self.account_id}\n"
                "CLOUDFLARE_SANDBOX_TOKEN=sandbox-fixture-token-not-real\n"
            )
        os.chmod(self.cf_env, 0o600)
        self.registry = os.path.join(self.base, "credentials.yaml")
        self.base_env = {
            "CLOUDFLARE_ENV_FILE": self.cf_env,
            "CLOUDFLARE_API_BASE": self.base_url,
            "SECRETS_STORE_ID": self.store_id,
            "AI_GATEWAY_ID": self.gateway_id,
            "CLOUDFLARE_ACCOUNT_ID": self.account_id,
            "CLOUDFLARE_SANDBOX_TOKEN": "sandbox-fixture-token-not-real",
        }

    def tearDown(self):
        self.tmp.cleanup()

    def write_registry(self, homes, rotation_lines):
        lines = [
            "credentials:",
            "  - id: sample-token",
            "    names:",
            "      - consumer: sample",
            "        name: SAMPLE_TOKEN",
            "    class: ai",
            "    issuer: test",
            "    verifiers:",
            "      - test",
            "    homes:",
        ]
        for home in homes:
            lines.append(f"      - {home}")
        lines += [
            "    consumers:",
            "      - sample.service",
            "    rotation:",
        ]
        for line in rotation_lines:
            lines.append(f"      {line}")
        lines += [
            "    status: active",
            '    notes: "fixture"',
            "",
        ]
        with open(self.registry, "w", encoding="utf-8") as fh:
            fh.write("\n".join(lines))

    def run_rotate(self, *args, extra_env=None):
        env = os.environ.copy()
        env.update(self.base_env)
        if extra_env:
            env.update(extra_env)
        return subprocess.run(
            [SCRIPT, "sample-token", "--registry", self.registry, *args],
            capture_output=True, text=True, env=env,
        )

    def printed_fingerprint(self, proc):
        m = re.search(r"\(sha256:([0-9a-f]{8})\)", proc.stdout)
        self.assertIsNotNone(m, proc.stdout)
        return m.group(1)

    def secret_requests(self, method):
        return [
            r for r in self.app.requests
            if r["method"] == method
            and "/secrets_store/stores/" in r["path"]
            and r["path"].endswith("/secrets")
        ]

    def test_secrets_store_home_creates_secret_with_value_in_body(self):
        self.write_registry(
            ["secrets-store:worker-secret@workers,ai_gateway"],
            ["method: generate", "restart: []", "verify: []"],
        )
        proc = self.run_rotate("--apply")
        self.assertEqual(proc.returncode, 0, proc.stderr)
        fp = self.printed_fingerprint(proc)
        self.assertIn("wrote secrets-store:worker-secret (created, scopes=workers,ai_gateway", proc.stdout)
        posts = self.secret_requests("POST")
        self.assertEqual(len(posts), 1)
        items = posts[0]["body"]
        self.assertEqual(len(items), 1)
        self.assertEqual(items[0]["name"], "worker-secret")
        self.assertEqual(items[0]["scopes"], ["workers", "ai_gateway"])
        self.assertEqual(items[0]["value_sha256"][:8], fp)
        self.assertEqual(self.secret_requests("PATCH"), [])
        self.assertEqual(len(self.app.secrets), 1)
        self.assertNotIn("value", self.app.secrets[0])

    def test_secrets_store_home_patches_existing_secret(self):
        self.app.secrets.append({"id": "sec-existing", "name": "worker-secret", "scopes": ["workers"]})
        self.write_registry(
            ["secrets-store:worker-secret@workers"],
            ["method: generate", "restart: []", "verify: []"],
        )
        proc = self.run_rotate("--apply")
        self.assertEqual(proc.returncode, 0, proc.stderr)
        fp = self.printed_fingerprint(proc)
        self.assertIn("wrote secrets-store:worker-secret (updated, scopes=workers, id=sec-existing)", proc.stdout)
        patches = [
            r for r in self.app.requests
            if r["method"] == "PATCH" and r["path"].endswith("/secrets/sec-existing")
        ]
        self.assertEqual(len(patches), 1)
        self.assertEqual(patches[0]["body"]["scopes"], ["workers"])
        self.assertEqual(patches[0]["body"]["value_sha256"][:8], fp)
        self.assertEqual(self.secret_requests("POST"), [])

    def test_ai_gateway_key_home_creates_secret_and_provider_config(self):
        self.write_registry(
            ["ai-gateway-key:opencode-go:team"],
            ["method: generate", "restart: []", "verify: []"],
        )
        proc = self.run_rotate("--apply")
        self.assertEqual(proc.returncode, 0, proc.stderr)
        fp = self.printed_fingerprint(proc)
        self.assertIn("wrote ai-gateway-key:opencode-go:team", proc.stdout)
        self.assertIn("secret weareheadless_opencode-go_team created", proc.stdout)
        self.assertIn("provider_config id=cfg-1 created", proc.stdout)
        posts = self.secret_requests("POST")
        self.assertEqual(len(posts), 1)
        item = posts[0]["body"][0]
        self.assertEqual(item["name"], "weareheadless_opencode-go_team")
        self.assertEqual(item["scopes"], ["ai_gateway"])
        self.assertEqual(item["value_sha256"][:8], fp)
        cfg_posts = [
            r for r in self.app.requests
            if r["method"] == "POST" and r["path"].endswith("/provider_configs")
        ]
        self.assertEqual(len(cfg_posts), 1)
        self.assertEqual(
            cfg_posts[0]["body"],
            {
                "alias": "team",
                "default_config": False,
                "provider_slug": "opencode-go",
            },
        )
        self.assertEqual(self.app.provider_configs[0]["provider_slug"], "opencode-go")
        self.assertEqual(self.app.provider_configs[0]["alias"], "team")

    def test_ai_gateway_key_home_updates_existing_secret_and_keeps_config(self):
        self.app.secrets.append({
            "id": "sec-existing",
            "name": "weareheadless_openrouter_default",
            "scopes": ["ai_gateway"],
        })
        self.app.provider_configs.append({
            "id": "cfg-existing",
            "provider_slug": "openrouter",
            "alias": "default",
            "default_config": True,
        })
        self.write_registry(
            ["ai-gateway-key:openrouter"],
            ["method: generate", "restart: []", "verify: []"],
        )
        proc = self.run_rotate("--apply")
        self.assertEqual(proc.returncode, 0, proc.stderr)
        fp = self.printed_fingerprint(proc)
        self.assertIn("secret weareheadless_openrouter_default updated", proc.stdout)
        self.assertIn("provider_config id=cfg-existing kept", proc.stdout)
        patches = [
            r for r in self.app.requests
            if r["method"] == "PATCH" and r["path"].endswith("/secrets/sec-existing")
        ]
        self.assertEqual(len(patches), 1)
        self.assertEqual(patches[0]["body"]["scopes"], ["ai_gateway"])
        self.assertEqual(patches[0]["body"]["value_sha256"][:8], fp)
        cfg_posts = [
            r for r in self.app.requests
            if r["method"] == "POST" and r["path"].endswith("/provider_configs")
        ]
        self.assertEqual(cfg_posts, [])

    def test_move_reads_source_value_and_writes_new_home_only(self):
        source = os.path.join(self.base, "llm.env")
        source_value = "old-fixture-provider-key-0123456789"
        with open(source, "w", encoding="utf-8") as fh:
            fh.write(f"OPENCODE={source_value}\nOTHER=keep\n")
        os.chmod(source, 0o600)
        before = open(source, encoding="utf-8").read()
        source_home = f"{source}:OPENCODE"
        self.write_registry(
            [source_home, "ai-gateway-key:opencode-go:default"],
            ["method: move", f"source_home: {source_home}", "restart: []", "verify: []"],
        )
        proc = self.run_rotate("--apply")
        self.assertEqual(proc.returncode, 0, proc.stderr)
        import hashlib
        expected_fp = hashlib.sha256(source_value.encode()).hexdigest()[:8]
        self.assertIn(f"moved sample-token to new home(s) (sha256:{expected_fp})", proc.stdout)
        self.assertEqual(open(source, encoding="utf-8").read(), before)
        posts = self.secret_requests("POST")
        self.assertEqual(len(posts), 1)
        item = posts[0]["body"][0]
        self.assertEqual(item["name"], "weareheadless_opencode-go_default")
        self.assertEqual(item["value_sha256"][:8], expected_fp)
        self.assertNotIn(source_value, proc.stdout + proc.stderr)
        cfg_posts = [
            r for r in self.app.requests
            if r["method"] == "POST" and r["path"].endswith("/provider_configs")
        ]
        self.assertEqual(cfg_posts[0]["body"]["default_config"], True)

    def test_cloudflare_token_creates_0600_file_and_revokes_old(self):
        self.app.tokens.append({
            "id": "old-token-id-0123456789abcdef",
            "name": "weareheadless-ai-gateway",
            "status": "active",
        })
        env_dir = os.path.join(self.base, "configs")
        os.makedirs(env_dir)
        target = os.path.join(env_dir, "ai-gateway.env")
        self.write_registry(
            [f"{target}:AI_GATEWAY_TOKEN"],
            [
                "method: cloudflare-token",
                "token_name: weareheadless-ai-gateway",
                "permission_group_id: pgfixture",
                "token_env: CLOUDFLARE_SANDBOX_TOKEN",
                "gateway_id: weareheadless",
                "url_key: AI_GATEWAY_URL",
                "restart: []",
                "verify: []",
            ],
        )
        proc = self.run_rotate("--apply")
        self.assertEqual(proc.returncode, 0, proc.stderr)
        import hashlib
        fp = hashlib.sha256(self.app.new_token_value.encode()).hexdigest()[:8]
        self.assertEqual(stat.S_IMODE(os.stat(target).st_mode), 0o600)
        text = open(target, encoding="utf-8").read()
        lines = {line.split("=", 1)[0]: line.split("=", 1)[1] for line in text.splitlines() if "=" in line}
        self.assertEqual(lines["AI_GATEWAY_TOKEN"], self.app.new_token_value)
        self.assertEqual(
            lines["AI_GATEWAY_URL"],
            f"https://gateway.ai.cloudflare.com/v1/{self.account_id}/weareheadless",
        )
        token_posts = [
            r for r in self.app.requests
            if r["method"] == "POST" and r["path"] == f"/accounts/{self.account_id}/tokens"
        ]
        self.assertEqual(len(token_posts), 1)
        body = token_posts[0]["body"]
        self.assertEqual(body["name"], "weareheadless-ai-gateway")
        policy = body["policies"][0]
        self.assertEqual(policy["effect"], "allow")
        self.assertEqual(policy["permission_groups"], [{"id": "pgfixture"}])
        self.assertEqual(
            policy["resources"],
            {f"com.cloudflare.api.account.{self.account_id}": "*"},
        )
        deletes = [r for r in self.app.requests if r["method"] == "DELETE"]
        self.assertEqual(len(deletes), 1)
        self.assertTrue(deletes[0]["path"].endswith("/tokens/old-token-id-0123456789abcdef"))
        self.assertIn("rotated sample-token API token new-token-id-0123456789abcdef01", proc.stdout)
        self.assertIn("revoked old-token-id-0123456789abcdef", proc.stdout)
        self.assertIn(f"sha256:{fp}", proc.stdout)
        self.assertNotIn(self.app.new_token_value, proc.stdout + proc.stderr)
        self.assertNotIn("old-token-id", proc.stderr)

    def test_cloudflare_token_dry_run_does_not_call_api_or_write(self):
        target = os.path.join(self.base, "dry.env")
        self.write_registry(
            [f"{target}:AI_GATEWAY_TOKEN"],
            [
                "method: cloudflare-token",
                "token_name: weareheadless-ai-gateway",
                "permission_group_id: pgfixture",
                "token_env: CLOUDFLARE_SANDBOX_TOKEN",
                "gateway_id: weareheadless",
                "url_key: AI_GATEWAY_URL",
                "restart: []",
                "verify: []",
            ],
        )
        proc = self.run_rotate("--dry-run")
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertIn("token name: weareheadless-ai-gateway", proc.stdout)
        self.assertEqual(self.app.requests, [])
        self.assertFalse(os.path.exists(target))


if __name__ == "__main__":
    unittest.main()


class ValueEnvAndMoveRotateTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.base = self.tmp.name
        self.env_file = os.path.join(self.base, "value.env")
        with open(self.env_file, "w", encoding="utf-8") as fh:
            fh.write("SAMPLE_TOKEN=old-fake-value\n")
        os.chmod(self.env_file, 0o600)
        self.registry = os.path.join(self.base, "credentials.yaml")

    def tearDown(self):
        self.tmp.cleanup()

    def write_registry(self, method, homes, runbook=None):
        lines = [
            "credentials:",
            "  - id: sample-token",
            "    names:",
            "      - consumer: test",
            "        name: SAMPLE_TOKEN",
            "    class: platform",
            "    issuer: test",
            "    verifiers:",
            "      - test",
            "    homes:",
        ]
        for home in homes:
            lines.append(f"      - {home}")
        lines += [
            "    consumers:",
            "      - test",
            "    rotation:",
            f"      method: {method}",
        ]
        if runbook:
            lines.append(f'      runbook: "{runbook}"')
        if method == "move":
            lines += [
                "      source_home: worker:fake-worker:SAMPLE_SECRET",
            ]
        lines += [
            "      restart:",
            '        - "true"',
            "      verify:",
            '        - "true"',
            "    status: active",
            '    notes: "fixture"',
            "",
        ]
        with open(self.registry, "w", encoding="utf-8") as fh:
            fh.write("\n".join(lines))

    def run_rotate(self, *args, env=None):
        full_env = os.environ.copy()
        full_env.pop("SAMPLE_NEW", None)
        if env:
            full_env.update(env)
        return subprocess.run(
            [SCRIPT, "sample-token", "--registry", self.registry, *args],
            capture_output=True, text=True, env=full_env,
        )

    def read_value(self):
        m = re.search(r"^SAMPLE_TOKEN=(.*)$", open(self.env_file, encoding="utf-8").read(), re.M)
        return m.group(1)

    def test_issuer_value_env_dry_run_then_apply_without_echo(self):
        self.write_registry("issuer", [f"{self.env_file}:SAMPLE_TOKEN"], runbook="do it")
        before = open(self.env_file, encoding="utf-8").read()
        dry = self.run_rotate("--dry-run", "--value-env", "SAMPLE_NEW")
        self.assertEqual(dry.returncode, 0, dry.stderr)
        self.assertIn("value source: env SAMPLE_NEW", dry.stdout)
        self.assertIn("dry-run", dry.stdout)
        self.assertEqual(open(self.env_file, encoding="utf-8").read(), before)

        new_value = "issuer-provided-new-fake-value-0123456789"
        proc = self.run_rotate("--apply", "--value-env", "SAMPLE_NEW", env={"SAMPLE_NEW": new_value})
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertEqual(self.read_value(), new_value)
        self.assertNotIn(new_value, proc.stdout + proc.stderr)
        self.assertNotIn("old-fake-value", proc.stdout + proc.stderr)
        import hashlib
        fp = hashlib.sha256(new_value.encode()).hexdigest()[:8]
        self.assertIn(f"rotated sample-token (sha256:{fp})", proc.stdout)

    def test_runbook_value_env_applies_all_homes_and_requires_variable(self):
        second = os.path.join(self.base, "second.env")
        with open(second, "w", encoding="utf-8") as fh:
            fh.write("SAMPLE_TOKEN=old2\n")
        os.chmod(second, 0o600)
        self.write_registry("runbook", [f"{self.env_file}:SAMPLE_TOKEN", f"{second}:SAMPLE_TOKEN"], runbook="manual steps")
        missing = self.run_rotate("--apply", "--value-env", "SAMPLE_NEW")
        self.assertEqual(missing.returncode, 2)
        self.assertIn("SAMPLE_NEW", missing.stderr)
        self.assertNotIn("old-fake-value", missing.stdout + missing.stderr)
        self.assertEqual(self.read_value(), "old-fake-value")

        new_value = "runbook-new-fake-value-0123456789"
        proc = self.run_rotate("--apply", "--value-env", "SAMPLE_NEW", env={"SAMPLE_NEW": new_value})
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertEqual(self.read_value(), new_value)
        self.assertIn(f"SAMPLE_TOKEN={new_value}", open(second, encoding="utf-8").read())
        self.assertNotIn(new_value, proc.stdout + proc.stderr)

    def test_move_from_worker_secret_refuses_without_new_value(self):
        self.write_registry("move", [f"worker:fake-worker:SAMPLE_SECRET", f"{self.env_file}:SAMPLE_TOKEN"])
        proc = self.run_rotate("--apply")
        self.assertEqual(proc.returncode, 2)
        self.assertIn("write-only", proc.stderr)
        self.assertIn("NEW value", proc.stderr)
        self.assertEqual(self.read_value(), "old-fake-value")

    def test_move_from_worker_secret_with_value_env_writes_new_value(self):
        self.write_registry("move", [f"worker:fake-worker:SAMPLE_SECRET", f"{self.env_file}:SAMPLE_TOKEN"])
        new_value = "moved-new-fake-value-0123456789"
        proc = self.run_rotate("--apply", "--value-env", "SAMPLE_NEW", env={"SAMPLE_NEW": new_value})
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertEqual(self.read_value(), new_value)
        self.assertNotIn(new_value, proc.stdout + proc.stderr)
        self.assertIn("moved sample-token", proc.stdout)

    def test_generate_accepts_value_env_override(self):
        self.write_registry("generate", [f"{self.env_file}:SAMPLE_TOKEN"])
        new_value = "explicit-generated-fake-value-0123456789"
        proc = self.run_rotate("--apply", "--value-env", "SAMPLE_NEW", env={"SAMPLE_NEW": new_value})
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertEqual(self.read_value(), new_value)
        self.assertNotIn(new_value, proc.stdout + proc.stderr)
