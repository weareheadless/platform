#!/usr/bin/env bash
# Roll platform Worker credentials from classic Worker secrets into the account Secrets Store.
#
# Dry-run is the default: prints the ordered per-credential plan, including the brief
# caller/callee mismatch windows, without reading values, calling Cloudflare or touching any
# Worker, host env file or service. Re-run with --apply after merging the code that uses the
# bindings. Values are never printed; issuer-provided values are read from environment variables.
#
# Usage:
#   ops/rollout-secrets-store.sh [--dry-run] [--apply] [--only ID[,ID...]]
#                                [--value-env ID=ENV_NAME ...] [--value-env ENV_NAME]
#
# For a credential whose registry move.new_value is value-env, the value is read from:
#   --value-env ID=ENV_NAME, or --value-env ENV_NAME when a single selected credential needs it,
#   otherwise ROLLOUT_<CREDENTIAL_ID_UPPER_WITH_UNDERSCORES>.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
exec python3 - "$ROOT" "$@" <<'PY'
import argparse
import hashlib
import importlib.util
import json
import os
import re
import secrets
import shlex
import subprocess
import sys
import tempfile
import urllib.error
import urllib.request

ROOT = sys.argv[1]
sys.path.insert(0, os.path.join(ROOT, "bin"))
import _credential_registry as cr  # noqa: E402

from importlib.machinery import SourceFileLoader
rot = SourceFileLoader("rotate", os.path.join(ROOT, "bin", "rotate")).load_module()

STORE_ID = "ba88b39e3bf346f0b2c4ebd4155a195d"
REGISTRY = os.environ.get("CREDENTIALS_REGISTRY", os.path.join(ROOT, "ops", "credentials.yaml"))
STATE_DIR = os.environ.get("ROLLOUT_STATE_DIR", "/home/admin/.cache/opencode-tmp/opencode/rollout-state")
DASHBOARD_BUILD_CMD = os.environ.get(
    "ROLLOUT_DASHBOARD_BUILD_CMD", "../../node_modules/.bin/opennextjs-cloudflare build"
)

# Order chosen so a credential that is local to one Worker or carries an operator-provided
# value is proven before two-sided and multi-Worker credentials. Every credential is independent
# (one value, one name), so this order is about blast radius and verification, not shared data.
ORDER = [
    # G items: platform-generated or copied from an existing home; no operator value needed.
    # Single-Worker secrets (own value only; no cross-service window)
    "session-secret",
    "ops-token",
    "cloudflare-sites-token",
    "tenant-assertion-jwk",
    "site-token-key",
    # Dashboard + Editorial map: callee accepts old+new (no mismatch window)
    "editorial-platform-token",
    # Two-sided / shared Workers
    "evidence-provider-token-dashboard",
    "evidence-provider-token-editorial",
    "platform-internal-token",
    "ingest-token",
    "gateway-assertion-token",
    # Sandbox (live then proof)
    "sandbox-token",
    "sandbox-proof-token",
    "gateway-crawlseo-token",
    "gateway-crawlseo-token-proof",
    "gateway-editorial-token",
    "gateway-evidence-token",
    "gateway-evidence-token-proof",
    # Evidence <-> CrawlSEO / dashboard
    "evidence-crawlseo-token",
    "workspace-gateway-token",
    # V items: user/issuer provides the new value, kept at the end so G-only runs need no input.
    "dashboard-unsplash-key",
    "stripe-webhook-secret",
    "stripe-secret-key",
]

# Classic Worker secrets that became plain vars in wrangler.jsonc. Deleted after the first
# successful headless-platform deployment (which carries the vars), never before it.
VAR_CLEANUP = {
    "headless-platform": ["EDITORIAL_URL", "EVIDENCE_PROVIDER_URL"],
}

WORKER_DEFS = {
    "headless-platform": {
        "dir_env": "HEADLESS_PLATFORM_DIR",
        "default_dir": "/home/admin/headless-platform",
        "config": "apps/web/wrangler.jsonc",
        "token_env": "CLOUDFLARE_SANDBOX_TOKEN",
    },
    "headless-sandbox": {
        "dir_env": "SANDBOX_DIR",
        "default_dir": "/srv/headless-platform/sandbox",
        "config": "wrangler.sandbox.jsonc",
        "token_env": "CLOUDFLARE_SANDBOX_TOKEN",
    },
    "headless-sandbox-proof": {
        "dir_env": "SANDBOX_DIR",
        "default_dir": "/srv/headless-platform/sandbox",
        "config": "wrangler.sandbox-proof.jsonc",
        "token_env": "CLOUDFLARE_SANDBOX_TOKEN",
    },
    "wh-evidence": {
        "dir_env": "EVIDENCE_DIR",
        "default_dir": "/home/admin/evidence-provider",
        "config": "wrangler.jsonc",
        "token_env": "CLOUDFLARE_SANDBOX_TOKEN",
    },
}


def as_list(value):
    if value is None:
        return []
    if isinstance(value, list):
        return value
    return [value]


def env_name_for(cid):
    return "ROLLOUT_" + re.sub(r"[^A-Za-z0-9]+", "_", cid).upper().strip("_")


def strip_store_name(home):
    spec = home[len("secrets-store:"):] if home.startswith("secrets-store:") else home
    if "@" in spec:
        spec = spec.split("@", 1)[0]
    return spec


def worker_target(name, workdir=None, config=None, token_env=None):
    default = WORKER_DEFS.get(name, {})
    wd = workdir or os.environ.get(default.get("dir_env", ""), default.get("default_dir", ""))
    cfg = config or default.get("config", "wrangler.jsonc")
    tenv = token_env if token_env is not None else default.get("token_env")
    return {"script": name, "workdir": wd, "config": cfg, "token_env": tenv}


def describe(cred):
    cid = cred["id"]
    move = cred.get("move") or {}
    store_names = [strip_store_name(h) for h in as_list(move.get("to"))]
    from_homes = as_list(move.get("from"))
    workers = {}
    binding_map = {}
    old_secrets = []
    for home in from_homes:
        if not isinstance(home, str) or not home.startswith("worker:"):
            continue
        kind = cr.parse_home(home)
        script, secret_name = kind[1], kind[2]
        workdir = kind[3] if len(kind) > 3 else None
        config = kind[4] if len(kind) > 4 else None
        token_env = kind[5] if len(kind) > 5 else None
        workers.setdefault(script, worker_target(script))
        old_secrets.append((script, secret_name))
        if len(store_names) == 1:
            store_name = store_names[0]
        elif "PREVIOUS" in secret_name:
            store_name = next((n for n in store_names if n.endswith("-previous")), store_names[-1])
        else:
            store_name = next((n for n in store_names if not n.endswith("-previous")), store_names[0])
        binding_env = secret_name
        # The new site-token-key store key has its own binding name so the classic
        # SITE_TOKEN_KEY can stay present until the re-seal pass reports oldKey=0.
        if secret_name == "SITE_TOKEN_KEY" and store_name == "site-token-key":
            binding_env = "SITE_TOKEN_KEY_STORE"
        binding_map.setdefault(script, {})[binding_env] = store_name
    hosts = []
    map_hosts = []
    for home in cred.get("homes") or []:
        if not isinstance(home, str):
            continue
        if home.startswith("secrets-store:") or home.startswith("worker:"):
            continue
        kind = cr.parse_home(home)
        if kind[0] != "host" or kind[2] is None:
            continue
        selector = kind[3] if len(kind) > 3 else None
        entry = {"path": kind[1], "key": kind[2], "selector": selector, "home": home}
        if selector:
            map_hosts.append(entry)
        else:
            hosts.append(entry)
    rot_cfg = cred.get("rotation") or {}
    restarts = [a for a in (rot_cfg.get("restart") or []) if isinstance(a, str)]
    verifies = [a for a in (rot_cfg.get("verify") or []) if isinstance(a, str)]
    source_home = rot_cfg.get("source_home") if isinstance(rot_cfg.get("source_home"), str) else None
    reseal = cid == "site-token-key"
    if map_hosts:
        mode = "map"
        window = "none: Editorial token map accepts old+new (new added beside old before deploy; old removed after verify)"
    elif len(workers) > 1:
        mode = "multi-worker"
        window = "brief window between the Worker deploys in one step (the shared store secret changes once; all bound Workers must be deployed in that step)"
    elif hosts:
        mode = "single"
        window = "brief window: host file updated before deploy, callee/client restarted immediately after Worker deploy; one value per name"
    else:
        mode = "worker-only"
        window = "none cross-service: only this Worker reads the value; binding wins on deploy and the old secret is deleted after verify"
    if hosts and len(workers) > 1:
        window = "brief browser window: host files written before deploy, all bound Workers deployed in one step, then host services restarted immediately (one value per name)"
    if reseal:
        mode = "worker-only"
        window = "none cross-service: the deploy keeps the classic SITE_TOKEN_KEY readable beside the new store binding, the reseal route converts D1 rows, and the old classic secret is deleted only after it reports oldKey=0"
    return {
        "id": cid,
        "cred": cred,
        "move": move,
        "store_names": store_names,
        "value_source": move.get("new_value") or "generate",
        "source_home": source_home,
        "reseal": reseal,
        "workers": workers,
        "binding_map": binding_map,
        "old_secrets": old_secrets,
        "hosts": hosts,
        "map_hosts": map_hosts,
        "restarts": restarts,
        "verifies": verifies,
        "mode": mode,
        "window": window,
    }


def load_plan():
    creds = {c["id"]: c for c in cr.load_registry(REGISTRY)}
    moving = {cid for cid, c in creds.items() if c.get("move")}
    if set(ORDER) != moving:
        missing = sorted(moving - set(ORDER))
        extra = sorted(set(ORDER) - moving)
        raise SystemExit(f"rollout order mismatch: missing from ORDER={missing} extra={extra}")
    return [describe(creds[cid]) for cid in ORDER]


def print_plan(entries):
    print(f"Secrets Store rollout plan (store {STORE_ID}) — dry-run: no changes")
    for script, secrets in VAR_CLEANUP.items():
        if any(script in e["binding_map"] for e in entries):
            print(
                f"After the first {script} deploy, delete obsolete classic Worker secrets "
                f"{', '.join(secrets)} (now plain vars in wrangler.jsonc)"
            )
    for idx, e in enumerate(entries, 1):
        vs = e["value_source"]
        if vs == "value-env":
            ev = e.get("env_var") or env_name_for(e["id"])
            vs = f"value-env (from ${ev}; never printed)"
        elif vs == "move":
            vs = f"move from host home {e.get('source_home')} (same value, never printed)"
        print(f"\n[{idx}/{len(entries)}] {e['id']} — new value: {vs}")
        print(f"  store secret(s): {', '.join(e['store_names'])} (scope workers)")
        if e["map_hosts"]:
            for h in e["map_hosts"]:
                fld, val = h["selector"]
                print(f"  callee map: add new token beside old in {h['path']} ({h['key']} {fld}={val}), restart, later remove old")
        for h in e["hosts"]:
            print(f"  host home: {h['path']}:{h['key']}")
        for script, bmap in e["binding_map"].items():
            t = e["workers"][script]
            for env_name, store_name in bmap.items():
                print(f"  binding: {script} {env_name} -> secrets-store:{store_name}@workers ({t['config']})")
        print(f"  rollback note: on failure, the new value stays at {os.path.join(STATE_DIR, e['id'] + '.new')} (0600) and the failure output lists every home written")
        print("  order:")
        n = 1
        if e["map_hosts"]:
            print(f"    {n}. add the new value beside the old token in the Editorial map and restart Editorial"); n += 1
        print(f"    {n}. create/update store secret(s) with the new value"); n += 1
        if e["value_source"] == "signing-key":
            print(f"    {n}. mint new tenant assertion keypair (current + previous public) into the two store secrets"); n += 1
        for h in e["hosts"]:
            print(f"    {n}. write host home {h['path']}:{h['key']} (before deploy; running service keeps old value until restart)"); n += 1
        scripts = list(e["binding_map"].keys())
        print(f"    {n}. deploy Worker(s) with binding(s): {', '.join(scripts)}"); n += 1
        if e["reseal"]:
            print(f"    {n}. call POST {platform_base()}/api/ops/reseal-site-secrets as OPS_TOKEN (dry-run; counts only)"); n += 1
            print(f"    {n}. call POST {platform_base()}/api/ops/reseal-site-secrets with apply=true and require oldKey=0 (counts only)"); n += 1
        for action in e["restarts"]:
            if e["map_hosts"] and "editorial" in action:
                continue
            print(f"    {n}. restart: {action}"); n += 1
        for action in e["verifies"]:
            print(f"    {n}. verify: {action}"); n += 1
        if e["map_hosts"]:
            print(f"    {n}. remove old token from Editorial map and restart"); n += 1
        for script, secret_name in e["old_secrets"]:
            print(f"    {n}. delete old classic Worker secret {script}:{secret_name}"); n += 1
        print(f"  window: {e['window']}")


# --- Re-seal pass for site-token-key ------------------------------------------------------

def platform_base():
    return os.environ.get("PLATFORM_BASE_URL", "https://app.weareheadless.com").rstrip("/")


def ops_token_value():
    for name in ("ROLLOUT_OPS_TOKEN", "OPS_TOKEN"):
        value = os.environ.get(name)
        if value:
            return value
    creds = {cred["id"]: cred for cred in cr.load_registry(REGISTRY)}
    for home in (creds.get("ops-token") or {}).get("homes") or []:
        if not isinstance(home, str):
            continue
        kind = cr.parse_home(home)
        if kind[0] == "host" and kind[2] == "OPS_TOKEN":
            value = cr.home_value(home)
            if value:
                return value
    return None


def post_reseal(apply):
    token = ops_token_value()
    if not token:
        raise RuntimeError("OPS_TOKEN is not available for reseal auth (set ROLLOUT_OPS_TOKEN)")
    body = json.dumps({"apply": bool(apply)}).encode("utf-8")
    request = urllib.request.Request(
        f"{platform_base()}/api/ops/reseal-site-secrets",
        data=body,
        method="POST",
        headers={
            "authorization": f"Bearer {token}",
            "content-type": "application/json",
            "user-agent": "headless-credential-registry/1",
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=60) as response:
            raw = response.read().decode("utf-8")
    except urllib.error.HTTPError as exc:
        raise RuntimeError(f"reseal-site-secrets failed: HTTP {exc.code}") from exc
    except Exception as exc:  # noqa: BLE001 - never include request headers
        raise RuntimeError(f"reseal-site-secrets failed: {type(exc).__name__}") from exc
    try:
        report = json.loads(raw)
    except ValueError as exc:
        raise RuntimeError("reseal-site-secrets returned non-JSON") from exc
    if not isinstance(report, dict):
        raise RuntimeError("reseal-site-secrets returned an unexpected body")
    return report


def print_reseal(report, label):
    def counts(key):
        table = report.get(key) if isinstance(report.get(key), dict) else {}
        return (
            f"total={table.get('total')} current={table.get('current')} old={table.get('old')} "
            f"unreadable={table.get('unreadable')} resealed={table.get('resealed')} conflicts={table.get('conflicts')}"
        )
    print(
        f"  reseal {label}: dryRun={report.get('dryRun')} oldKey={report.get('oldKey')} "
        f"unreadable={report.get('unreadable')}; sites {counts('sites')}; "
        f"site_connections {counts('siteConnections')}"
    )


# --- JSONC config rendering for per-credential deploy -------------------------------------

def strip_jsonc(text):
    out = []
    i = 0
    n = len(text)
    in_string = False
    escape = False
    while i < n:
        ch = text[i]
        if in_string:
            out.append(ch)
            if escape:
                escape = False
            elif ch == "\\":
                escape = True
            elif ch == '"':
                in_string = False
            i += 1
            continue
        if ch == '"':
            in_string = True
            out.append(ch)
            i += 1
            continue
        if ch == "/" and i + 1 < n and text[i + 1] == "/":
            while i < n and text[i] not in "\r\n":
                i += 1
            continue
        if ch == "/" and i + 1 < n and text[i + 1] == "*":
            i += 2
            while i + 1 < n and not (text[i] == "*" and text[i + 1] == "/"):
                i += 1
            i += 2
            continue
        out.append(ch)
        i += 1
    cleaned = "".join(out)
    cleaned = re.sub(r",(\s*[}\]])", r"\1", cleaned)
    return cleaned


def store_secret_names():
    items = rot._cf_list(
        f"/secrets_store/stores/{STORE_ID}/secrets", token_env="CLOUDFLARE_SANDBOX_TOKEN"
    )
    names = set()
    for item in items:
        if isinstance(item, dict) and isinstance(item.get("name"), str):
            names.add(item["name"])
    return names


def render_config(worker, bindings, existing_names=None):
    base_path = os.path.join(worker["workdir"], worker["config"])
    with open(base_path, "r", encoding="utf-8") as fh:
        cfg = json.loads(strip_jsonc(fh.read()))
    existing = store_secret_names() if existing_names is None else existing_names
    overlay = dict(bindings)
    entries = []
    seen = set()
    for entry in cfg.get("secrets_store_secrets") or []:
        if not isinstance(entry, dict):
            continue
        binding_env = entry.get("binding")
        secret_name = entry.get("secret_name")
        if not isinstance(binding_env, str) or not isinstance(secret_name, str):
            continue
        if binding_env in overlay:
            entries.append({"binding": binding_env, "store_id": STORE_ID, "secret_name": overlay[binding_env]})
            seen.add(binding_env)
        elif secret_name == "ai-gateway-token" or secret_name in existing:
            entries.append(entry)
            seen.add(binding_env)
    for binding_env, store_name in sorted(overlay.items()):
        if binding_env not in seen:
            entries.append({"binding": binding_env, "store_id": STORE_ID, "secret_name": store_name})
    cfg["secrets_store_secrets"] = entries
    directory = os.path.dirname(base_path)
    fd, tmp = tempfile.mkstemp(prefix=".rollout-wrangler-", suffix=".jsonc", dir=directory)
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        json.dump(cfg, fh, indent=2)
        fh.write("\n")
    return tmp


def restore_store_bindings(worker, bindings):
    """Persist bindings omitted from wrangler.jsonc until their store secret exists.

    The three issuer-held V credentials (stripe-secret-key, stripe-webhook-secret,
    dashboard-unsplash-key) stay classic Worker secrets until the rollout applies them; their
    store bindings are absent from the checked-in config so ordinary deploys do not fail. Once a
    V id is applied and its secret is in the store, put its binding back into the config.
    """
    base_path = os.path.join(worker["workdir"], worker["config"])
    with open(base_path, "r", encoding="utf-8") as fh:
        text = fh.read()
    added = []
    for binding_env, store_name in sorted(bindings.items()):
        if re.search(r'"binding"\s*:\s*"' + re.escape(binding_env) + r'"', text):
            continue
        marker = '"secrets_store_secrets": ['
        index = text.find(marker)
        if index < 0:
            raise RuntimeError(f"{worker['config']} has no secrets_store_secrets array")
        insert_at = index + len(marker)
        entry = (
            f'\n    {{ "binding": "{binding_env}", "store_id": "{STORE_ID}", '
            f'"secret_name": "{store_name}" }},'
        )
        text = text[:insert_at] + entry + text[insert_at:]
        added.append(binding_env)
    if not added:
        return
    mode = os.stat(base_path).st_mode & 0o777
    tmp = base_path + ".rollout-tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        fh.write(text)
    os.chmod(tmp, mode)
    os.replace(tmp, base_path)
    print(f"  restored store binding(s) in {worker['config']}: {', '.join(sorted(added))}")


def config_vars(worker):
    base_path = os.path.join(worker["workdir"], worker["config"])
    try:
        with open(base_path, "r", encoding="utf-8") as fh:
            cfg = json.loads(strip_jsonc(fh.read()))
    except (OSError, ValueError):
        return set()
    vars_cfg = cfg.get("vars")
    return set(vars_cfg) if isinstance(vars_cfg, dict) else set()


def wrangler_run(argv, workdir, token_env):
    cmd = shlex.split(os.environ.get("WRANGLER_CMD", "npx wrangler")) + argv
    env = rot._command_env(token_env)
    return subprocess.run(cmd, cwd=workdir, env=env, capture_output=True, text=True)


def wrangler(argv, workdir, token_env):
    proc = wrangler_run(argv, workdir, token_env)
    if proc.returncode != 0:
        detail = (proc.stderr or proc.stdout or "").strip().splitlines()
        msg = detail[-1][:200] if detail else f"exit {proc.returncode}"
        raise RuntimeError(f"wrangler {' '.join(argv[:2])} failed: {msg}")


def build_dashboard(worker):
    cwd = os.path.join(worker["workdir"], "apps", "web")
    cmd = shlex.split(DASHBOARD_BUILD_CMD)
    proc = subprocess.run(cmd, cwd=cwd, env=rot._command_env(worker["token_env"]), capture_output=True, text=True)
    if proc.returncode != 0:
        detail = (proc.stderr or proc.stdout or "").strip().splitlines()
        msg = detail[-1][:200] if detail else f"exit {proc.returncode}"
        raise RuntimeError(f"dashboard build failed: {msg}")
    print("  built dashboard (opennextjs-cloudflare build)")


def enable_workers_dev():
    _status, body = rot._cf_request(
        "POST",
        "/workers/scripts/headless-platform/subdomain",
        {"enabled": True},
        token_env="CLOUDFLARE_SANDBOX_TOKEN",
    )
    if isinstance(body, dict) and body.get("success") is False:
        raise RuntimeError("re-enabling workers.dev failed")
    print("  re-enabled workers.dev for headless-platform")


def verify_dashboard_login():
    url = platform_base() + "/login"
    request = urllib.request.Request(
        url,
        # Not text/html: the Clerk development middleware answers document navigations
        # without its dev-browser cookie with a handshake redirect, while an API-style accept
        # renders the login page itself.
        headers={"User-Agent": "headless-credential-registry/1", "Accept": "application/json"},
    )
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            if response.status != 200:
                raise RuntimeError(f"dashboard /login returned HTTP {response.status}")
    except urllib.error.HTTPError as exc:
        raise RuntimeError(f"dashboard /login returned HTTP {exc.code}") from exc
    except Exception as exc:  # noqa: BLE001 - never include headers
        raise RuntimeError(f"dashboard /login failed: {type(exc).__name__}") from exc
    print("  verified dashboard /login 200")


def delete_classic_secret(worker, script, secret_name, describe="old classic Worker secret"):
    proc = wrangler_run(
        ["secret", "delete", secret_name, "--name", script, "--config", worker["config"]],
        worker["workdir"],
        worker["token_env"],
    )
    if proc.returncode == 0:
        print(f"  deleted {describe} {script}:{secret_name}")
        return "deleted"
    listing = wrangler_run(
        ["secret", "list", "--name", script, "--config", worker["config"]],
        worker["workdir"],
        worker["token_env"],
    )
    names = []
    if listing.returncode == 0:
        try:
            parsed = json.loads(listing.stdout or "[]")
            if isinstance(parsed, list):
                names = [item.get("name") for item in parsed if isinstance(item, dict)]
        except ValueError:
            names = []
    if secret_name not in names:
        if describe == "old classic Worker secret":
            print(f"  classic Worker secret {script}:{secret_name} already replaced by the store binding on deploy")
        else:
            print(f"  {describe} {script}:{secret_name} already absent (replaced by the config var on deploy)")
        return "already_replaced"
    detail = (proc.stderr or proc.stdout or "").strip().splitlines()
    msg = detail[-1][:200] if detail else f"exit {proc.returncode}"
    raise RuntimeError(f"wrangler secret delete failed for {script}:{secret_name}: {msg}")


def write_state_file(cid, value):
    os.makedirs(STATE_DIR, mode=0o700, exist_ok=True)
    try:
        os.chmod(STATE_DIR, 0o700)
    except OSError:
        pass
    path = os.path.join(STATE_DIR, cid + ".new")
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    try:
        os.fchmod(fd, 0o600)
        os.write(fd, value.encode("utf-8"))
    finally:
        os.close(fd)
    return path


def clear_state_file(path):
    try:
        os.unlink(path)
    except FileNotFoundError:
        pass


def run_verify_hook(cid):
    hook = os.environ.get("ROLLOUT_VERIFY_HOOK", "").strip()
    if not hook:
        return
    argv = shlex.split(hook) + [cid]
    proc = subprocess.run(argv, env=rot._command_env(), capture_output=True, text=True)
    if proc.stdout:
        sys.stdout.write(proc.stdout if proc.stdout.endswith("\n") else proc.stdout + "\n")
    if proc.stderr:
        sys.stderr.write(proc.stderr if proc.stderr.endswith("\n") else proc.stderr + "\n")
    if proc.returncode != 0:
        raise RuntimeError(f"verification hook failed for {cid} (exit {proc.returncode})")


def run_action(action):
    if action.startswith("manual:"):
        print(f"  manual: {action[7:].strip()}")
        return True
    ok, msg = rot.run_command(action)
    if not ok:
        raise RuntimeError(f"command failed: {action}: {msg}")
    return True


def rollout_one(e, value, migrated_bindings, state):
    cid = e["id"]
    print(f"\nApplying {cid} ...")
    state_path = write_state_file(cid, value)
    homes_written = []
    actions_done = []
    try:
        # 1. Editorial map callees that accept old+new: add new beside old before deploying callers.
        for h in e["map_hosts"]:
            fld, wanted = h["selector"]
            rot.write_json_map_token(h["path"], h["key"], (fld, wanted), value)
            homes_written.append(f"map:{h['path']}:{h['key']}({fld}={wanted})")
            print(f"  map: added new token beside old in {h['path']} ({h['key']} {fld}={wanted})")
        if e["map_hosts"]:
            for action in e["restarts"]:
                if "editorial" in action:
                    run_action(action)
                    actions_done.append(f"restart:{action}")

        # 2. Write host homes (plain env files) with the new value before deploy, without restarting
        #    yet; running services keep the old value until the restart right after deploy.
        groups = {}
        for h in e["hosts"]:
            groups.setdefault(h["path"], set()).add(h["key"])
        for path, keys in groups.items():
            rot.write_env_homes(path, sorted(keys), value)
            for h in e["hosts"]:
                if h["path"] == path:
                    homes_written.append(h["home"])
            print(f"  wrote host home {path} ({len(keys)} key(s))")

        # 3. Create/update store secret(s).
        if e["value_source"] == "signing-key":
            rc = rot.apply_signing_key(e["cred"])
            if rc:
                raise RuntimeError(f"signing-key rotation failed for {cid}")
            for name in e["store_names"]:
                homes_written.append(f"secrets-store:{name}@workers")
        else:
            for name in e["store_names"]:
                action, secret_id = rot.write_secrets_store(name, ["workers"], value)
                homes_written.append(f"secrets-store:{name}@workers")
                print(f"  wrote secrets-store:{name} ({action}, scopes=workers, id={secret_id})")

        # 4. Deploy every affected Worker in one step with all migrated bindings plus this one.
        for script, bmap in e["binding_map"].items():
            migrated_bindings.setdefault(script, {}).update(bmap)
        existing_names = store_secret_names() if e["binding_map"] else set()
        for script in e["binding_map"]:
            worker = e["workers"][script]
            tmp = render_config(worker, migrated_bindings[script], existing_names)
            rel = os.path.relpath(tmp, worker["workdir"])
            try:
                wrangler(["deploy", "--config", rel], worker["workdir"], worker["token_env"])
            finally:
                try:
                    os.unlink(tmp)
                except OSError:
                    pass
            homes_written.append(f"worker:{script}")
            print(f"  deployed {script} with binding(s): {', '.join(sorted(e['binding_map'][script]))}")
            if e["value_source"] == "value-env":
                restore_store_bindings(worker, e["binding_map"][script])
            if script == "headless-platform":
                enable_workers_dev()
                verify_dashboard_login()

        # 4b. Re-seal site credentials with the new store key while the classic secret is still
        #     readable; the old classic secret is deleted only if the pass reports oldKey=0.
        if e["reseal"]:
            dry = post_reseal(False)
            print_reseal(dry, "dry-run")
            report = post_reseal(True)
            print_reseal(report, "apply")
            homes_written.append("d1:reseal-site-secrets")
            if report.get("oldKey") != 0:
                raise RuntimeError(f"reseal reported oldKey={report.get('oldKey')}; keeping the old classic secret")

        # 5. Callee/client restart immediately after deploy (single-value env names: this is the
        #    brief window; the callee is updated in the same step as the deploy).
        for action in e["restarts"]:
            if e["map_hosts"] and "editorial" in action:
                continue
            run_action(action)
            actions_done.append(f"restart:{action}")

        # 6. Verify.
        for action in e["verifies"]:
            run_action(action)

        # 7. Editorial map old-token cleanup after success.
        if e["map_hosts"]:
            for h in e["map_hosts"]:
                fld, wanted = h["selector"]
                rot.remove_json_map_tokens(h["path"], h["key"], (fld, wanted), value)
                homes_written.append(f"map-old-removed:{h['path']}:{h['key']}({fld}={wanted})")
                print(f"  map: removed old token from {h['path']} ({h['key']} {fld}={wanted})")
            for action in e["restarts"]:
                if "editorial" in action:
                    run_action(action)
                    actions_done.append(f"restart:{action}")

        # 7b. External live verification hook, before any classic secret is removed.
        run_verify_hook(cid)

        # 8. Delete old classic Worker secrets only after deploy + verification passed (for
        #    site-token-key, only after the reseal pass above reported oldKey=0). A same-named
        #    Secrets Store binding replaces the classic secret when the Worker deploys, so an
        #    absent classic secret is a success, not a failure.
        for script, secret_name in e["old_secrets"]:
            worker = e["workers"][script]
            outcome = delete_classic_secret(worker, script, secret_name)
            actions_done.append(f"classic:{script}:{secret_name}:{outcome}")

        # 9. Once the dashboard carrying the URL vars is deployed, remove the obsolete classic
        #    Worker secrets those URLs used to live in. Done once per script per run.
        for script in e["binding_map"]:
            if script not in VAR_CLEANUP or script in state["var_cleanup_done"]:
                continue
            worker = e["workers"][script]
            declared_vars = config_vars(worker)
            done = True
            for secret_name in VAR_CLEANUP[script]:
                if secret_name not in declared_vars:
                    print(f"  kept classic Worker secret {script}:{secret_name} (not a plain var in {worker['config']} yet)")
                    done = False
                    continue
                outcome = delete_classic_secret(
                    worker, script, secret_name, describe="obsolete classic Worker secret"
                )
                actions_done.append(f"classic:{script}:{secret_name}:{outcome}")
            if done:
                state["var_cleanup_done"].add(script)

        clear_state_file(state_path)
    except Exception as exc:
        exc.rollback_detail = {
            "state_path": state_path,
            "homes": homes_written,
            "actions": actions_done,
        }
        raise
    print(f"  verified {cid} (sha256:{hashlib.sha256(value.encode('utf-8')).hexdigest()[:8]})")


def main():
    ap = argparse.ArgumentParser(description="Roll platform Worker credentials into Secrets Store (dry-run default).")
    ap.add_argument("--dry-run", action="store_true", help="print the plan only (default)")
    ap.add_argument("--apply", action="store_true", help="create store secrets, write homes, deploy, verify, delete old secrets")
    ap.add_argument("--only", "--credential", dest="only", default=None,
                    help="comma-separated credential id(s) to include, in plan order")
    ap.add_argument("--value-env", action="append", default=[], metavar="[ID=]ENV_NAME",
                    help="environment variable holding an issuer/runbook credential value (repeatable)")
    args = ap.parse_args(sys.argv[2:])
    if args.apply and args.dry_run:
        print("error: choose either --dry-run or --apply", file=sys.stderr)
        return 2
    plan = load_plan()
    only = None
    if args.only:
        only = [part.strip() for part in args.only.split(",") if part.strip()]
        known = {e["id"] for e in plan}
        unknown = [cid for cid in only if cid not in known]
        if unknown:
            print(f"error: unknown credential id(s): {', '.join(unknown)}", file=sys.stderr)
            return 2
        plan = [e for e in plan if e["id"] in only]
    env_map = {}
    single_env = None
    for raw in args.value_env:
        if "=" in raw:
            cid, var = raw.split("=", 1)
            env_map[cid.strip()] = var.strip()
        else:
            single_env = raw.strip()
    needed = [e for e in plan if e["value_source"] == "value-env"]
    if single_env:
        if len(needed) == 1:
            env_map[needed[0]["id"]] = single_env
        elif args.only and len(only) == 1 and needed:
            env_map[needed[0]["id"]] = single_env
        else:
            print("error: --value-env NAME without ID= needs --only with one issuer credential", file=sys.stderr)
            return 2
    for e in plan:
        if e["value_source"] == "value-env":
            e["env_var"] = env_map.get(e["id"]) or env_name_for(e["id"])
    dry_run = not args.apply
    print_plan(plan)
    if dry_run:
        print("\ndry-run: no values read, no changes written. Re-run with --apply to roll out.")
        return 0
    # Preflight every issuer/runbook value before the first mutation so a missing variable cannot
    # leave the rollout half applied. Values stay in memory and are never echoed.
    values = {}
    missing = []
    for e in plan:
        vs = e["value_source"]
        cid = e["id"]
        if vs == "value-env":
            raw = os.environ.get(e["env_var"])
            if not raw:
                missing.append((cid, f"environment variable {e['env_var']} is not set"))
            else:
                values[cid] = raw
        elif vs == "move":
            source = e.get("source_home")
            raw = cr.home_value(source) if source else None
            if not raw:
                missing.append((cid, f"source home {source or '(none)'} has no value"))
            else:
                values[cid] = raw
        elif vs == "generate":
            values[cid] = secrets.token_urlsafe(32)
    if missing:
        for cid, what in missing:
            print(f"error: {what} for credential {cid}", file=sys.stderr)
        return 2
    migrated_bindings = {}
    state = {"var_cleanup_done": set(), "dashboard_built": False}
    if any("headless-platform" in e["binding_map"] for e in plan):
        try:
            build_dashboard(worker_target("headless-platform"))
        except Exception as exc:  # noqa: BLE001 - never print values, stop before any credential
            print(f"FAILED dashboard build: {exc}", file=sys.stderr)
            return 1
        state["dashboard_built"] = True
    for e in plan:
        cid = e["id"]
        value = values.get(cid, "")
        try:
            rollout_one(e, value, migrated_bindings, state)
        except Exception as exc:  # noqa: BLE001 - report the failed credential, never a value
            print(f"FAILED {cid}: {exc}", file=sys.stderr)
            detail = getattr(exc, "rollback_detail", None)
            if detail:
                print(f"ROLLBACK NOTE {cid}:", file=sys.stderr)
                print(f"  new value kept at {detail['state_path']} (0600) for completion or retry", file=sys.stderr)
                written = ", ".join(detail["homes"]) if detail["homes"] else "(none)"
                print(f"  homes written before failure: {written}", file=sys.stderr)
                done = ", ".join(detail["actions"]) if detail["actions"] else "(none)"
                print(f"  actions completed: {done}", file=sys.stderr)
            return 1
    print(f"\nrollout complete: {len(plan)} credential(s) moved to Secrets Store {STORE_ID}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
PY
