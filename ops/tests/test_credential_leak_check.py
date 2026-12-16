import json
import os
import stat
import subprocess
import tempfile
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
SCRIPT = os.path.join(ROOT, "bin", "credential-leak-check")
FAKE = "fake-secret-value-0123456789abcdef"


def write_registry(path, homes, cred_id="test-cred", status="active"):
    lines = [
        "credentials:",
        f"  - id: {cred_id}",
        "    names:",
        "      - consumer: test",
        "        name: TEST_TOKEN",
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
        "      method: generate",
        "      restart: []",
        "      verify: []",
        f"    status: {status}",
        '    notes: "test fixture"',
        "",
    ]
    with open(path, "w", encoding="utf-8") as fh:
        fh.write("\n".join(lines))


class LeakCheckTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.base = self.tmp.name
        self.home_dir = os.path.join(self.base, "home")
        self.scan_dir = os.path.join(self.base, "scan")
        os.makedirs(self.home_dir)
        os.makedirs(self.scan_dir)
        self.home_file = os.path.join(self.home_dir, "app.env")
        with open(self.home_file, "w", encoding="utf-8") as fh:
            fh.write(f"TEST_TOKEN={FAKE}\n")
        os.chmod(self.home_file, 0o600)
        self.registry = os.path.join(self.base, "credentials.yaml")
        write_registry(self.registry, [f"{self.home_file}:TEST_TOKEN"])

    def tearDown(self):
        self.tmp.cleanup()

    def run_check(self, roots=None, extra=None):
        cmd = [SCRIPT, "--registry", self.registry, "--roots", roots or self.scan_dir, "--json"]
        if extra:
            cmd += extra
        return subprocess.run(cmd, capture_output=True, text=True)

    def parse(self, proc):
        out = []
        for line in proc.stdout.splitlines():
            if line.strip():
                out.append(json.loads(line))
        return out

    def test_clean_scan_and_home_skipped(self):
        proc = self.run_check()
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertEqual(proc.stdout.strip(), "")
        self.assertNotIn(FAKE, proc.stdout + proc.stderr)

    def test_value_leak_found_without_value_in_output(self):
        leak = os.path.join(self.scan_dir, "leaked.txt")
        with open(leak, "w", encoding="utf-8") as fh:
            fh.write("prefix " + FAKE + " suffix\n")
        proc = self.run_check()
        self.assertEqual(proc.returncode, 1)
        findings = self.parse(proc)
        leaks = [f for f in findings if f["kind"] == "leak"]
        self.assertEqual(len(leaks), 1)
        self.assertEqual(leaks[0]["credential_id"], "test-cred")
        self.assertEqual(leaks[0]["path"], leak)
        self.assertNotIn(FAKE, proc.stdout + proc.stderr)

    def test_quiet_suppresses_output(self):
        with open(os.path.join(self.scan_dir, "leaked.txt"), "w", encoding="utf-8") as fh:
            fh.write(FAKE)
        proc = self.run_check(extra=["--quiet"])
        self.assertEqual(proc.returncode, 1)
        self.assertEqual(proc.stdout, "")

    def test_file_mode_wider_than_0640(self):
        os.chmod(self.home_file, 0o644)
        proc = self.run_check()
        self.assertEqual(proc.returncode, 1)
        findings = self.parse(proc)
        modes = [f for f in findings if f["kind"] == "file-mode"]
        self.assertTrue(any(f["path"] == self.home_file for f in modes))
        self.assertNotIn(FAKE, proc.stdout + proc.stderr)

    def test_group_readable_home_is_allowed(self):
        os.chmod(self.home_file, 0o640)
        os.chmod(self.home_dir, 0o750)
        proc = self.run_check()
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)

    def test_unregistered_credential_key(self):
        env_file = os.path.join(self.scan_dir, ".env")
        with open(env_file, "w", encoding="utf-8") as fh:
            fh.write("OTHER_TOKEN=some-other-value\nPLAIN=value\n")
        os.chmod(env_file, 0o600)
        proc = self.run_check()
        self.assertEqual(proc.returncode, 1)
        findings = self.parse(proc)
        keys = [f for f in findings if f["kind"] == "unregistered-key"]
        self.assertEqual(len(keys), 1)
        self.assertEqual(keys[0]["path"], env_file)
        self.assertIn("OTHER_TOKEN", keys[0]["detail"])
        self.assertNotIn("some-other-value", proc.stdout)

    def test_world_writable_directory(self):
        ww = os.path.join(self.scan_dir, "open")
        os.makedirs(ww)
        os.chmod(ww, 0o777)
        proc = self.run_check()
        self.assertEqual(proc.returncode, 1)
        findings = self.parse(proc)
        dirs = [f for f in findings if f["kind"] == "world-writable-dir"]
        self.assertTrue(any(f["path"] == ww for f in dirs))

    def test_skips_node_modules_git_objects_binary_and_large_files(self):
        nm = os.path.join(self.scan_dir, "node_modules")
        os.makedirs(nm)
        with open(os.path.join(nm, "a.txt"), "w", encoding="utf-8") as fh:
            fh.write(FAKE)
        gitobj = os.path.join(self.scan_dir, ".git", "objects")
        os.makedirs(gitobj)
        with open(os.path.join(gitobj, "blob"), "w", encoding="utf-8") as fh:
            fh.write(FAKE)
        binary = os.path.join(self.scan_dir, "binary.bin")
        with open(binary, "wb") as fh:
            fh.write(b"\x00\x01" + FAKE.encode())
        large = os.path.join(self.scan_dir, "large.txt")
        with open(large, "w", encoding="utf-8") as fh:
            fh.write(FAKE)
            fh.write("x" * (5 * 1024 * 1024 + 10))
        # .git/config is not skipped and should be scanned
        gitconfig = os.path.join(self.scan_dir, ".git", "config")
        with open(gitconfig, "w", encoding="utf-8") as fh:
            fh.write("token = " + FAKE + "\n")
        proc = self.run_check()
        self.assertEqual(proc.returncode, 1)
        findings = self.parse(proc)
        leaks = [f for f in findings if f["kind"] == "leak"]
        paths = {f["path"] for f in leaks}
        self.assertEqual(paths, {gitconfig})

    def test_multiple_roots(self):
        other = os.path.join(self.base, "other")
        os.makedirs(other)
        leak = os.path.join(other, "copy.txt")
        with open(leak, "w", encoding="utf-8") as fh:
            fh.write(FAKE)
        proc = subprocess.run(
            [SCRIPT, "--registry", self.registry, "--roots", f"{self.scan_dir},{other}", "--json"],
            capture_output=True, text=True,
        )
        self.assertEqual(proc.returncode, 1)
        findings = self.parse(proc)
        self.assertEqual({f["path"] for f in findings if f["kind"] == "leak"}, {leak})


    def test_json_map_selector_extracts_token_and_skips_home(self):
        env_file = os.path.join(self.home_dir, "map.env")
        with open(env_file, "w", encoding="utf-8") as fh:
            fh.write('TOKENS={"' + FAKE + '":{"actor":"sample-actor","tenant":"t"}}\n')
        os.chmod(env_file, 0o600)
        write_registry(self.registry, [f"{env_file}:TOKENS#actor=sample-actor"])
        leak = os.path.join(self.scan_dir, "leaked.txt")
        with open(leak, "w", encoding="utf-8") as fh:
            fh.write("prefix " + FAKE + " suffix\n")
        proc = self.run_check()
        self.assertEqual(proc.returncode, 1, proc.stderr)
        findings = self.parse(proc)
        leaks = [f for f in findings if f["kind"] == "leak"]
        self.assertEqual(len(leaks), 1)
        self.assertEqual(leaks[0]["path"], leak)
        self.assertNotIn(FAKE, proc.stdout + proc.stderr)
        self.assertFalse(any(f["path"] == env_file and f["kind"] == "leak" for f in findings))

if __name__ == "__main__":
    unittest.main()
