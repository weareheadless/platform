#!/usr/bin/env python3
"""Test-only stdio bridge from Platform's validated handoff to Editorial's real adapter.

Run from a separate Editorial checkout with ``PYTHONPATH=src`` and JSON on stdin.
This file is an offline contract-test harness only: it is never imported by Platform runtime,
never holds credentials and performs no network, writer or storage call. It imports Editorial's
actual ``build_research_commissioning_input`` and commissioning/reporting validation; it does not
copy or reimplement them.
"""

from __future__ import annotations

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
from editorial.providers.commission import CoverageSnapshot, Scope  # noqa: E402
from editorial.providers.reporting_packet import build_reporting_packet  # noqa: E402
from editorial.providers.research_commissioning import (  # noqa: E402
    build_research_commissioning_input,
)

HANDOFF_SCHEMA = "platform-market-intelligence-handoff/1"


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


def main() -> int:
    data = json.load(sys.stdin)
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
    json.dump(_summarize(result, expectations), sys.stdout, ensure_ascii=False)
    sys.stdout.write("\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
