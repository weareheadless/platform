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


if __name__ == "__main__":
    unittest.main()
