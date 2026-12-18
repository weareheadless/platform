#!/usr/bin/env python3
"""Test-only stdio bridge from Platform to Editorial's real offline contracts.

Run from a separate Editorial checkout with ``PYTHONPATH=src`` and JSON on stdin.
This file is an offline contract-test harness only: it is never imported by Platform runtime,
never holds credentials and performs no network, writer or storage call. Its default operation
imports Editorial's actual ``build_research_commissioning_input`` and commissioning/reporting
validation; the optional ``research_assessment`` operation mounts Editorial's opt-in FastAPI
router on a real ``create_app`` application and drives it through ``TestClient`` (in-process
ASGI, no sockets). It copies or reimplements neither path.
"""

from __future__ import annotations

import base64
import hashlib
import json
import os
import socket
import sys
from dataclasses import asdict, is_dataclass
from typing import Any


def _deny_external(*_args: Any, **_kwargs: Any) -> None:
    raise AssertionError("network is forbidden in the offline Editorial harness")


socket.socket.connect = _deny_external  # type: ignore[method-assign]
socket.socket.connect_ex = _deny_external  # type: ignore[method-assign]
socket.create_connection = _deny_external  # type: ignore[assignment]
socket.getaddrinfo = _deny_external  # type: ignore[assignment]

from editorial import commissioning  # noqa: E402
from editorial.models import Brief, Post, PostState  # noqa: E402
from editorial.providers.commission import (  # noqa: E402
    CoverageItem,
    CoverageSnapshot,
    FactAssertion,
    Scope,
)
from editorial.providers.reporting_packet import build_reporting_packet  # noqa: E402
from editorial.providers.research_commissioning import (  # noqa: E402
    build_research_commissioning_input,
)

HANDOFF_SCHEMA = "platform-market-intelligence-handoff/1"
MAX_STDIO_LINE_BYTES = 4 * 1024 * 1024


def _read_stdio_message() -> dict[str, Any]:
    """Read one bounded newline-delimited JSON message from the Node bridge."""
    raw = sys.stdin.buffer.readline(MAX_STDIO_LINE_BYTES + 1)
    if not raw or len(raw) > MAX_STDIO_LINE_BYTES:
        raise ValueError("invalid or oversized bridge message")
    try:
        decoded = json.loads(raw.decode("utf-8"))
    except Exception:  # noqa: BLE001 - malformed bridge protocol is fatal
        raise ValueError("invalid bridge JSON") from None
    if not isinstance(decoded, dict):
        raise ValueError("bridge message must be an object")
    return decoded


def _write_stdio_message(message: dict[str, Any]) -> None:
    """Write one bounded newline-delimited JSON message to the Node bridge."""
    raw = (json.dumps(message, ensure_ascii=False) + "\n").encode("utf-8")
    if len(raw) > MAX_STDIO_LINE_BYTES:
        raise ValueError("oversized bridge message")
    sys.stdout.buffer.write(raw)
    sys.stdout.buffer.flush()


def _jsonable(value: Any) -> Any:
    if is_dataclass(value):
        return _jsonable(asdict(value))
    if isinstance(value, dict):
        return {key: _jsonable(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [_jsonable(item) for item in value]
    return value


def _make_post(inputs: Any, expectations: dict[str, Any]) -> Post:
    deliverable = expectations.get("deliverable", "article")
    brief = Brief.model_validate(
        {
            "tenant": expectations["tenant"],
            "destination": {
                "adapter": "filesystem",
                "site_id": expectations["site_id"],
                "domain": "northport.example",
            },
            "deliverable": deliverable,
            "locales": ["en"],
            "target": {"mode": "new"},
            "metadata": {"topic_identity": expectations["topic_identity"]},
            "topic": {
                "question": inputs.request.reader_question,
                "angle": "What the provider read says.",
                "primary_keyword": "market stall licence fees",
            },
            "evidence": {
                "manifest_hash": inputs.expected.manifest_hash,
                "min_sources": 1,
            },
            "policy": {
                "approval": "none",
                "publish": False,
                "min_words": 40,
                "fact_check_rounds": 0,
            },
        }
    )
    return Post(
        id=inputs.assignment_id,
        tenant=expectations["tenant"],
        state=PostState.QUEUED,
        brief=brief,
    )


def _summarize(result: Any, expectations: dict[str, Any]) -> dict[str, Any]:
    summary: dict[str, Any] = {
        "status": result.status,
        "reason": result.reason,
        "held": result.held,
        "consideration": result.consideration,
        "skipped": result.skipped,
        "missing_refs": list(result.missing_refs),
        "disposition": result.disposition,
        "terminal": result.terminal,
        "retryable": result.retryable,
        "provenance": _jsonable(result.provenance) if result.provenance is not None else None,
        "material": _jsonable(result.material) if result.material is not None else None,
        "facts": [_jsonable(fact) for fact in result.facts],
        "implications": list(result.implications),
        "uncertainty": list(result.uncertainty),
        "unresolved_questions": list(result.unresolved_questions),
        "counterevidence": list(result.counterevidence),
        "inputs": None,
        "commission_validation": None,
        "commission_decision": None,
        "packet_hold": None,
        "environment_keys": sorted(os.environ.keys()),
    }
    inputs = result.inputs
    if inputs is not None:
        manifest = inputs.manifest
        summary["inputs"] = {
            "assignment_id": inputs.assignment_id,
            "manifest_id": manifest.get("id"),
            "manifest_hash": manifest.get("hash"),
            "manifest_purpose": manifest.get("purpose"),
            "manifest_expires_at": manifest.get("expiresAt"),
            "passage_count": len(manifest.get("passages", ())),
            "passage_ids": [row.get("passageId") for row in manifest.get("passages", ())],
            "required_fact_keys": [req.key for req in inputs.request.required_facts],
            "reader_question": inputs.request.reader_question,
            "topic_identity": inputs.request.topic_identity,
            "selected_run_ids": list(inputs.expected.selected_run_ids),
        }
        post = _make_post(inputs, expectations)
        validation = commissioning.validate_commission_inputs(post, inputs)
        summary["commission_validation"] = (
            None
            if validation is None
            else {"reason": validation[0], "refs": list(validation[1])}
        )
        packet = build_reporting_packet(
            inputs.manifest,
            expected=inputs.expected,
            request=inputs.request,
            provenance=inputs.provenance,
        )
        summary["packet_hold"] = (
            None
            if packet.hold is None
            else {
                "reason": packet.hold.reason,
                "missing_refs": list(packet.hold.missing_refs),
            }
        )
        decision = packet.decision
        summary["commission_decision"] = (
            None
            if decision is None
            else {
                "disposition": decision.disposition,
                "reason": decision.reason,
                "missing_refs": list(decision.missing_refs),
                "target_id": decision.target_id,
                "target_revision": decision.target_revision,
            }
        )
    return summary


def _run_research_assessment(data: dict[str, Any]) -> dict[str, Any]:
    """Drive Editorial's opt-in POST /v1/research-assessments via FastAPI TestClient.

    Three test-only context modes are supported:
    - ``platform_lookup``: a strict JSON ``lookup`` object (or null) is supplied to
      Editorial's real ``create_platform_context_resolver`` and mounted on the router. This
      proves the Platform TS lookup producer JSON over the actual resolver boundary (legacy
      precomputed-lookup harness case).
    - ``platform_lookup_transport``: Editorial's real opt-in
      ``create_platform_lookup_transport`` performs its actual async HTTP request through
      ``httpx.MockTransport``. The MockTransport handler sends that request over bounded
      two-way stdio to the Node bridge, which invokes Platform's service handler and returns
      its exact status/headers/body; the transport then resolves the lookup itself.
    - default ``trusted``: trusted context (including the expected companion digest) is a
      separate harness input, never read from the HTTP request or Platform handoff.

    No network socket or inherited environment value is used.
    """

    import copy
    import tempfile
    from datetime import datetime
    from pathlib import Path

    from fastapi.testclient import TestClient

    from editorial.api import create_app
    from editorial.config import Settings, Token
    from editorial.research_assessment_api import (
        TrustedResearchAssessmentContext,
        create_research_assessment_router,
    )

    request = data.get("request")
    if not isinstance(request, dict):
        raise ValueError("research_assessment needs a request object")
    method = request.get("method")
    path = request.get("path")
    headers = request.get("headers") or {}
    body = request.get("body")
    if not isinstance(method, str) or not isinstance(path, str):
        raise ValueError("request needs method and path")
    if not isinstance(headers, dict):
        raise ValueError("request headers must be an object")
    if not isinstance(body, str):
        body = json.dumps(body)

    def aware(value: Any) -> datetime:
        if not isinstance(value, str):
            raise ValueError("trusted time must be an ISO string")
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
        if parsed.tzinfo is None:
            raise ValueError("trusted time must be timezone-aware")
        return parsed

    resolver_calls: list[list[str]] = []
    lookup_transport_responses: list[dict[str, Any]] = []
    mode = data.get("mode", "trusted")

    if mode == "platform_lookup":
        tenant = data.get("tenant")
        if not isinstance(tenant, str):
            raise ValueError("platform_lookup mode needs a tenant string")
        other_tenant = data.get("other_tenant", "other_tenant")
        if not isinstance(other_tenant, str):
            raise ValueError("other_tenant must be a string")
        clock_value = aware(data.get("clock"))
        lookup_payload = data.get("lookup")
        lookup_error = data.get("lookup_error")
        if lookup_error is not None and not isinstance(lookup_error, str):
            raise ValueError("lookup_error must be a string or null")

        from editorial.research_assessment_resolver import create_platform_context_resolver

        async def injected_lookup(tenant_id: str, run_id: str) -> Any:
            resolver_calls.append([tenant_id, run_id])
            if lookup_error is not None:
                raise RuntimeError("injected lookup outage")
            if lookup_payload is None:
                return None
            return copy.deepcopy(lookup_payload)

        resolver = create_platform_context_resolver(
            lookup=injected_lookup,
            clock=lambda: clock_value,
        )
    elif mode == "platform_lookup_transport":
        tenant = data.get("tenant")
        if not isinstance(tenant, str):
            raise ValueError("platform_lookup_transport mode needs a tenant string")
        other_tenant = data.get("other_tenant", "other_tenant")
        if not isinstance(other_tenant, str):
            raise ValueError("other_tenant must be a string")
        clock_value = aware(data.get("clock"))
        transport_config = data.get("lookup_transport")
        if not isinstance(transport_config, dict):
            raise ValueError("platform_lookup_transport mode needs a lookup_transport object")
        origin = transport_config.get("origin")
        token = transport_config.get("token")
        timeout = transport_config.get("timeout")
        if not isinstance(origin, str) or not isinstance(token, str):
            raise ValueError("lookup_transport needs synthetic origin and token strings")
        if isinstance(timeout, bool) or not isinstance(timeout, (int, float)):
            raise ValueError("lookup_transport needs a numeric timeout")

        import httpx

        from editorial.research_assessment_lookup_transport import (
            MAX_RESPONSE_BYTES,
            create_platform_lookup_transport,
        )
        from editorial.research_assessment_resolver import create_platform_context_resolver

        callback_count = 0
        max_callback_request_bytes = 1024 * 1024

        async def stdio_callback_handler(request: httpx.Request) -> httpx.Response:
            nonlocal callback_count
            if callback_count >= 1:
                raise ValueError("lookup callback limit exceeded")
            callback_count += 1
            request_body = request.content
            if len(request_body) > max_callback_request_bytes:
                raise ValueError("lookup callback request too large")
            callback_headers = {
                name: value for name, value in request.headers.items()
            }
            _write_stdio_message(
                {
                    "type": "lookup_callback",
                    "request": {
                        "method": request.method,
                        "url": str(request.url),
                        "headers": callback_headers,
                        "bodyBase64": base64.b64encode(request_body).decode("ascii"),
                    },
                }
            )
            response_message = _read_stdio_message()
            if response_message.get("type") != "lookup_callback_response":
                raise ValueError("invalid lookup callback response")
            status = response_message.get("status")
            response_headers = response_message.get("headers")
            body_base64 = response_message.get("bodyBase64")
            if (
                isinstance(status, bool)
                or not isinstance(status, int)
                or not 100 <= status <= 599
                or not isinstance(response_headers, dict)
                or any(
                    not isinstance(key, str) or not isinstance(value, str)
                    for key, value in response_headers.items()
                )
                or not isinstance(body_base64, str)
            ):
                raise ValueError("invalid lookup callback response fields")
            try:
                response_body = base64.b64decode(body_base64, validate=True)
            except Exception:  # noqa: BLE001 - malformed bridge bytes are fatal
                raise ValueError("invalid lookup callback body") from None
            if len(response_body) > MAX_RESPONSE_BYTES:
                raise ValueError("lookup callback response too large")
            response = httpx.Response(
                status_code=status,
                headers=response_headers,
                content=response_body,
            )
            try:
                response_text = response_body.decode("utf-8")
            except UnicodeDecodeError:
                response_text = ""
            lookup_transport_responses.append(
                {
                    "status": response.status_code,
                    "body": response_text,
                }
            )
            return response

        lookup_transport = create_platform_lookup_transport(
            origin=origin,
            token=token,
            timeout=timeout,
            transport=httpx.MockTransport(stdio_callback_handler),
        )

        async def tracked_lookup(tenant_id: str, run_id: str) -> Any:
            resolver_calls.append([tenant_id, run_id])
            return await lookup_transport(tenant_id, run_id)

        resolver = create_platform_context_resolver(
            lookup=tracked_lookup,
            clock=lambda: clock_value,
        )
    elif mode == "trusted":
        trusted = data.get("trusted")
        if not isinstance(trusted, dict):
            raise ValueError("research_assessment needs a trusted object")
        tenant = trusted["tenant"]
        other_tenant = trusted.get("other_tenant", "other_tenant")
        if "expected_companion_digest" not in trusted:
            raise ValueError("trusted context must pin expected_companion_digest independently")
        expected_digest = trusted["expected_companion_digest"]
        if expected_digest is not None and not isinstance(expected_digest, str):
            raise ValueError("trusted expected_companion_digest must be a string or null")
        coverage = None
        coverage_config = trusted.get("coverage")
        if isinstance(coverage_config, dict):
            coverage_items = []
            raw_items = coverage_config.get("items", [])
            if not isinstance(raw_items, list):
                raise ValueError("trusted coverage items must be a list")
            for item in raw_items:
                if not isinstance(item, dict):
                    raise ValueError("trusted coverage item must be an object")
                raw_facts = item.get("facts", [])
                if not isinstance(raw_facts, list):
                    raise ValueError("trusted coverage item facts must be a list")
                coverage_items.append(
                    CoverageItem(
                        canonical_id=item["canonical_id"],
                        revision=item["revision"],
                        topic_identity=item["topic_identity"],
                        facts=tuple(
                            FactAssertion(
                                key=fact["key"],
                                value=fact["value"],
                                scope=fact.get("scope", ""),
                                qualification=fact.get("qualification", ""),
                            )
                            for fact in raw_facts
                        ),
                        aliases=tuple(item.get("aliases", ())),
                        locales=tuple(item.get("locales", ())),
                        adapters=tuple(item.get("adapters", ())),
                    )
                )
            coverage = CoverageSnapshot(
                snapshot_id=coverage_config["snapshot_id"],
                revision=coverage_config["revision"],
                scope=Scope(trusted["tenant"], trusted["site_id"]),
                items=tuple(coverage_items),
                complete=bool(coverage_config.get("complete", True)),
            )
        context = TrustedResearchAssessmentContext(
            expected_companion_digest=expected_digest,
            scope=Scope(trusted["tenant"], trusted["site_id"]),
            profile_id=trusted["profile_id"],
            profile_revision=trusted["profile_revision"],
            profile_hash=trusted["profile_hash"],
            context_expiry=aware(trusted["context_expiry"]),
            change_led=trusted["change_led"],
            assignment_id=trusted["assignment_id"],
            purpose=trusted["purpose"],
            topic_identity=trusted["topic_identity"],
            coverage=coverage,
        )
        clock_value = aware(trusted["as_of"])

        def resolver(tenant_id: str, run_id: str) -> TrustedResearchAssessmentContext | None:
            resolver_calls.append([tenant_id, run_id])
            if tenant_id == trusted["tenant"] and run_id == trusted["run_id"]:
                return context
            return None
    else:
        raise ValueError("unknown research_assessment mode")

    token_specs = {
        "write-token": Token(
            token="write-token",
            tenant=tenant,
            scopes={"read", "write"},
        ),
        "read-token": Token(
            token="read-token",
            tenant=tenant,
            scopes={"read"},
        ),
        "other-token": Token(
            token="other-token",
            tenant=other_tenant,
            scopes={"read", "write"},
        ),
    }

    with tempfile.TemporaryDirectory(prefix="platform-editorial-assessment-") as tmp:
        root = Path(tmp)
        settings = Settings(
            db_path=str(root / "editorial.db"),
            artifact_dir=str(root / "artifacts"),
            voice_dir=str(Path.cwd() / "voices"),
            candidate_file=str(root / "candidates.json"),
            prompt_dir=str(root / "prompts"),
            writer="fake",
            adapters={"filesystem"},
            allow_anon=False,
            tokens=token_specs,
        )
        app = create_app(settings, start_worker=False)
        app.include_router(
            create_research_assessment_router(
                context_resolver=resolver,
                clock=lambda: clock_value,
            )
        )
        with TestClient(app) as client:
            response = client.request(
                method,
                path,
                content=body,
                headers={str(key): str(value) for key, value in headers.items()},
            )
            try:
                response_body = response.json() if response.content else None
            except Exception:  # noqa: BLE001 - non-JSON error surface
                response_body = None
            output = {
                "status": response.status_code,
                "body": response_body,
                "resolver_calls": resolver_calls,
                "environment_keys": sorted(os.environ.keys()),
            }
            if mode == "platform_lookup_transport":
                output["lookup_transport_responses"] = lookup_transport_responses
            return output


def _run_commissioning(data: dict[str, Any]) -> dict[str, Any]:
    handoff = data.get("handoff")
    expectations = data.get("expectations")
    if not isinstance(handoff, dict) or not isinstance(expectations, dict):
        raise ValueError("harness input needs handoff and expectations objects")
    if handoff.get("schemaVersion") != HANDOFF_SCHEMA:
        raise ValueError("invalid handoff schemaVersion")
    legacy_response = handoff.get("legacyResponse")
    companion_response = handoff.get("companionResponse")
    if not isinstance(legacy_response, dict) or not isinstance(companion_response, dict):
        raise ValueError("handoff needs legacyResponse and companionResponse objects")
    if "status" not in legacy_response or "body" not in legacy_response:
        raise ValueError("legacyResponse needs status and body")
    if "status" not in companion_response or "body" not in companion_response:
        raise ValueError("companionResponse needs status and body")
    expected_digest = handoff.get("envelopeDigest")
    if expected_digest is not None and not isinstance(expected_digest, str):
        raise ValueError("envelopeDigest must be a sha256 string or null")

    coverage = None
    coverage_config = expectations.get("coverage")
    if isinstance(coverage_config, dict):
        coverage = CoverageSnapshot(
            snapshot_id=coverage_config["snapshot_id"],
            revision=coverage_config["revision"],
            scope=Scope(expectations["tenant"], expectations["site_id"]),
            items=(),
            complete=bool(coverage_config.get("complete", True)),
        )

    kwargs: dict[str, Any] = {
        "tenant": expectations["tenant"],
        "site_id": expectations["site_id"],
        "run_id": expectations["run_id"],
        "profile_revision": expectations["profile_revision"],
        "profile_hash": expectations["profile_hash"],
        "assignment_id": expectations["assignment_id"],
        "purpose": expectations["purpose"],
        "topic_identity": expectations["topic_identity"],
        "profile_id": expectations["profile_id"],
        "as_of": expectations["as_of"],
        "context_expiry": expectations["context_expiry"],
        "expected_companion_digest": expected_digest,
        "coverage": coverage,
        "change_led": expectations.get("change_led", True),
    }
    for optional in (
        "coverage_snapshot_id",
        "expected_question",
        "explicit_target_canonical_id",
        "explicit_target_revision",
        "manifest_id",
    ):
        if optional in expectations:
            kwargs[optional] = expectations[optional]

    result = build_research_commissioning_input(
        legacy_response, companion_response, **kwargs
    )
    return _summarize(result, expectations)


def main() -> int:
    data = _read_stdio_message()
    if data.get("operation") == "research_assessment":
        output = _run_research_assessment(data)
    else:
        output = _run_commissioning(data)
    json.dump(output, sys.stdout, ensure_ascii=False)
    sys.stdout.write("\n")
    sys.stdout.flush()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
