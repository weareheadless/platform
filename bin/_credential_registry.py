#!/usr/bin/env python3
"""Minimal loader for ops/credentials.yaml and host-home value reader.

Standard library only. The YAML subset is the block style used by the registry:
mappings, lists of scalars, lists of mappings, quoted scalars and empty/flow
lists. Values are read into memory and never logged.
"""

import json
import os
import re
import subprocess

DEFAULT_REGISTRY = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "ops", "credentials.yaml"
)


def _strip_comment(line):
    out = []
    quote = None
    i = 0
    while i < len(line):
        ch = line[i]
        if quote:
            out.append(ch)
            if ch == quote and (quote == "'" or i == 0 or line[i - 1] != "\\"):
                quote = None
        else:
            if ch in ('"', "'"):
                quote = ch
                out.append(ch)
            elif ch == "#" and (not out or out[-1].isspace()):
                break
            else:
                out.append(ch)
        i += 1
    return "".join(out).rstrip()


def _parse_scalar(text):
    text = text.strip()
    if text == "":
        return ""
    if text == "[]":
        return []
    if text == "{}":
        return {}
    if text.startswith("[") and text.endswith("]"):
        inner = text[1:-1].strip()
        if not inner:
            return []
        return [_parse_scalar(part) for part in inner.split(",")]
    if len(text) >= 2 and text[0] == text[-1] and text[0] in ('"', "'"):
        q = text[0]
        body = text[1:-1]
        if q == '"':
            body = body.replace('\\"', '"').replace("\\\\", "\\")
        else:
            body = body.replace("''", "'")
        return body
    return text


_MAP_LINE = re.compile(r"^([A-Za-z0-9_.-]+):(?:\s+(.*))?$")


def _lines(text):
    raw = text.splitlines()
    result = []
    for line in raw:
        stripped = line.rstrip()
        if not stripped.strip():
            continue
        if stripped.lstrip().startswith("#"):
            continue
        cleaned = _strip_comment(stripped)
        if not cleaned.strip():
            continue
        indent = len(cleaned) - len(cleaned.lstrip(" "))
        result.append((indent, cleaned.strip()))
    return result


def _parse_block(lines, i, indent):
    if i >= len(lines):
        return None, i
    if lines[i][1].startswith("- ") or lines[i][1] == "-":
        return _parse_list(lines, i, indent)
    return _parse_map(lines, i, indent)


def _parse_map(lines, i, indent):
    result = {}
    while i < len(lines):
        ind, content = lines[i]
        if ind < indent:
            break
        if ind > indent:
            break
        if content.startswith("- ") or content == "-":
            break
        m = _MAP_LINE.match(content)
        if not m:
            i += 1
            continue
        key = m.group(1)
        rest = m.group(2)
        i += 1
        if rest is None or rest.strip() == "":
            if i < len(lines) and lines[i][0] > ind:
                val, i = _parse_block(lines, i, lines[i][0])
            else:
                val = None
        else:
            val = _parse_scalar(rest)
        result[key] = val
    return result, i


def _parse_list(lines, i, indent):
    result = []
    while i < len(lines):
        ind, content = lines[i]
        if ind != indent or not (content.startswith("- ") or content == "-"):
            break
        item = content[1:].strip()
        i += 1
        if not item:
            if i < len(lines) and lines[i][0] > indent:
                val, i = _parse_block(lines, i, lines[i][0])
            else:
                val = ""
            result.append(val)
            continue
        m = _MAP_LINE.match(item)
        if m and (m.group(2) is not None or item.rstrip().endswith(":")):
            synth = [(indent + 2, item)]
            while i < len(lines) and lines[i][0] > indent:
                synth.append(lines[i])
                i += 1
            val, _ = _parse_map(synth, 0, indent + 2)
            result.append(val)
        else:
            result.append(_parse_scalar(item))
    return result, i


def load_registry(path=None):
    path = path or DEFAULT_REGISTRY
    with open(path, "r", encoding="utf-8") as fh:
        text = fh.read()
    lines = _lines(text)
    doc, _ = _parse_block(lines, 0, lines[0][0] if lines else 0)
    creds = doc.get("credentials") if isinstance(doc, dict) else None
    if not isinstance(creds, list):
        raise ValueError("registry has no credentials list")
    return creds


def parse_home(home):
    """Return (kind, ...) for a registry home string.

    A worker home may carry an optional wrangler working directory, config
    path and Cloudflare API token environment variable after the secret name:
    ``worker:<script>:<secret>[@<workdir>][#<config>][?token_env=<ENV>]``.
    A host home may select one entry of a JSON object stored in an env value:
    ``<path>:<KEY>#<field>=<value>`` (for example an EDITORIAL_TOKENS actor).
    """
    if home.startswith("worker:"):
        parts = home.split(":", 2)
        if len(parts) != 3:
            raise ValueError(f"bad worker home: {home}")
        secret_part = parts[2]
        token_env = None
        if "?" in secret_part:
            secret_part, query = secret_part.split("?", 1)
            for item in query.split("&"):
                if item.startswith("token_env="):
                    token_env = item.split("=", 1)[1] or None
        config = None
        if "#" in secret_part:
            secret_part, config = secret_part.split("#", 1)
        workdir = None
        if "@" in secret_part:
            secret_part, workdir = secret_part.split("@", 1)
        if not secret_part:
            raise ValueError(f"bad worker home: {home}")
        return ("worker", parts[1], secret_part, workdir, config, token_env)
    if home.startswith("d1:"):
        return ("d1", home[3:])
    if home.startswith("postgres:"):
        return ("postgres", home[9:])
    if home.startswith("secrets-store:"):
        spec = home[len("secrets-store:"):]
        scopes = None
        if "@" in spec:
            spec, scope_text = spec.split("@", 1)
            scopes = [part.strip() for part in scope_text.split(",") if part.strip()]
        if not spec:
            raise ValueError(f"bad secrets-store home: {home}")
        return ("secrets-store", spec, scopes)
    if home.startswith("ai-gateway-key:"):
        spec = home[len("ai-gateway-key:"):]
        provider, sep, alias = spec.partition(":")
        alias = alias if sep and alias else "default"
        if not provider:
            raise ValueError(f"bad ai-gateway-key home: {home}")
        return ("ai-gateway-key", provider, alias)
    selector = None
    if "#" in home:
        base, sel = home.rsplit("#", 1)
        if "=" in sel:
            field, value = sel.split("=", 1)
            if field and value:
                home = base
                selector = (field, value)
    if ":" in home:
        path, key = home.rsplit(":", 1)
        return ("host", path, key, selector)
    return ("host", home, None, selector)


def read_file_bytes(path, sudo=True):
    try:
        with open(path, "rb") as fh:
            return fh.read()
    except PermissionError:
        if not sudo:
            raise
        proc = subprocess.run(["sudo", "-n", "cat", path], capture_output=True)
        if proc.returncode != 0:
            raise PermissionError(path)
        return proc.stdout


def parse_value(data, path, key):
    if isinstance(data, bytes):
        text = data.decode("utf-8", "replace")
    else:
        text = data
    if key is None:
        return text.strip()
    # dotenv style
    for line in text.splitlines():
        s = line.strip()
        if not s or s.startswith("#"):
            continue
        if s.startswith("export "):
            s = s[7:].strip()
        if "=" in s:
            k, _, v = s.partition("=")
            if k.strip() == key:
                v = v.strip()
                if len(v) >= 2 and v[0] == v[-1] and v[0] in ('"', "'"):
                    v = v[1:-1]
                return v
    # simple YAML mapping line
    for line in text.splitlines():
        s = line.strip()
        if s.startswith("#") or ":" not in s:
            continue
        k, _, v = s.partition(":")
        if k.strip() == key:
            v = v.strip()
            if len(v) >= 2 and v[0] == v[-1] and v[0] in ('"', "'"):
                v = v[1:-1]
            if v:
                return v
    # JSON object
    if path.endswith(".json"):
        try:
            obj = json.loads(text)
            if isinstance(obj, dict) and key in obj and isinstance(obj[key], str):
                return obj[key]
        except ValueError:
            pass
    return None


def home_values(home, sudo=True):
    """Every value a host home names, without printing or storing secrets.

    A plain home returns at most one value. A JSON-map selector returns every
    token key whose metadata matches the selector (more than one only while a
    rotation has added the replacement beside the old token).
    """
    kind = parse_home(home)
    if kind[0] != "host":
        return []
    path, key = kind[1], kind[2]
    selector = kind[3] if len(kind) > 3 else None
    try:
        data = read_file_bytes(path, sudo=sudo)
    except (FileNotFoundError, PermissionError, IsADirectoryError):
        return []
    value = parse_value(data, path, key)
    if value is None:
        return []
    if selector is None:
        return [value]
    field, wanted = selector
    try:
        obj = json.loads(value)
    except ValueError:
        return []
    if not isinstance(obj, dict):
        return []
    out = []
    for token, meta in obj.items():
        if isinstance(meta, dict) and str(meta.get(field, "")) == wanted:
            out.append(str(token))
    return out


def home_value(home, sudo=True):
    values = home_values(home, sudo=sudo)
    return values[0] if values else None


def all_host_homes(registry):
    seen = []
    for cred in registry:
        for home in cred.get("homes") or []:
            kind = parse_home(home)
            if kind[0] == "host" and kind[1] not in [p for p, _ in seen]:
                seen.append((kind[1], kind[2]))
            elif kind[0] == "host":
                seen.append((kind[1], kind[2]))
    return seen
