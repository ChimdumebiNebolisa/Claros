"""Exercise the authorized Realtime credential route through the real service."""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from backend.config import Settings
from backend.main import create_app
from backend.realtime import (
    IssuedRealtimeCredential,
    RealtimeCredentialIssuer,
    RealtimeSessionContext,
)
from backend.service import AssignmentApplicationService, build_assignment_service
from backend.storage import LocalObjectStore
from backend.tests.integration.test_assignment_flow import _create_sample

ORIGIN = "http://testserver"
MUTATION_HEADERS = {"Origin": ORIGIN, "Sec-Fetch-Site": "same-origin"}
NOW = datetime(2040, 1, 1, tzinfo=UTC)


@dataclass
class MutableClock:
    value: datetime = NOW

    def __call__(self) -> datetime:
        return self.value


@dataclass
class CapturingIssuer:
    calls: list[tuple[RealtimeSessionContext | None, str]] = field(default_factory=list)

    async def exchange_offer(self, credential, offer):
        assert credential.session_id == "sess_service_integration"
        assert offer == "v=0"
        return "v=0 test answer"

    async def issue(
        self, *, context: RealtimeSessionContext | None = None, safety_subject: str
    ) -> IssuedRealtimeCredential:
        self.calls.append((context, safety_subject))
        return IssuedRealtimeCredential(
            session_id="sess_service_integration",
            client_secret="ek_service_integration",  # noqa: S106
            expires_at=NOW + timedelta(seconds=60),
        )


def _settings(storage_root: Path, **overrides: object) -> Settings:
    values: dict[str, object] = {
        "environment": "test",
        "storage_backend": "local",
        "local_storage_path": storage_root,
        "public_origin": ORIGIN,
        "cookie_secret": "realtime-owner-secret-with-sufficient-entropy",
        "review_token_secret": "realtime-review-secret-with-sufficient-entropy",
        "semantic_engine": "current",
        "realtime_engine": "current",
    }
    values.update(overrides)
    return Settings(_env_file=None, **values)


def test_realtime_configuration_requires_a_server_key_and_wires_the_issuer(
    tmp_path: Path,
) -> None:
    with pytest.raises(ValidationError, match="OpenAI Realtime"):
        _settings(tmp_path / "missing", realtime_engine="openai", openai_api_key=None)

    service = build_assignment_service(
        _settings(
            tmp_path / "configured",
            realtime_engine="openai",
            openai_api_key="server-only-test-key",
        )
    )

    assert isinstance(service.realtime_credential_issuer, RealtimeCredentialIssuer)


def _activate(owner, body):
    aid = body["assignment_id"]
    qid = body["question_id"]
    base = f"/api/v2/assignments/{aid}"
    state = owner.get(base + "/tutor-state").json()
    response = owner.post(
        f"{base}/questions/{qid}/tutor-context",
        json={
            "assignment_version": body["assignment_version"],
            "expected_tutor_revision": state["tutor_revision"],
        },
        headers=MUTATION_HEADERS,
    )
    assert response.status_code == 200, response.text
    return response.json()["context_epoch"]


def test_guidance_route_uses_owned_verified_source_and_withholds_leaked_text(tmp_path):
    from backend.tests.tutoring.test_semantics import Script, plan, verdict

    settings = _settings(tmp_path / "objects")
    service = build_assignment_service(settings)
    app = create_app(settings=settings, assignment_service=service)
    with TestClient(app) as owner:
        a = _create_sample(owner)
        q = a["questions"][0]
        aid, qid = a["assignment_id"], q["question_id"]
        base = f"/api/v2/assignments/{aid}/questions/{qid}"
        leaked = "Sunlight supplies energy for photosynthesis."
        old = {
            "assignment_version": a["version"],
            "history": [{"speaker": "student", "text": "Hint?"}],
            "proposed": leaked,
        }
        with TestClient(app) as visitor:
            assert (
                visitor.post(base + "/guidance", json=old, headers=MUTATION_HEADERS).status_code
                == 404
            )
        assert owner.post(base + "/guidance", json=old, headers=MUTATION_HEADERS).status_code == 410
        epoch = _activate(
            owner, {"assignment_id": aid, "assignment_version": a["version"], "question_id": qid}
        )
        body = {
            "assignment_version": a["version"],
            "context_epoch": epoch,
            "turn_id": "hint",
            "expected_tutor_revision": 1,
            "modality": "typed",
            "final_text": "Can I have a hint?",
        }
        provider = Script(
            plan(leaked, target_refs=[qid]),
            verdict(
                target_refs=[qid],
                decision="abstain",
                missing_assessed_component_disclosure="direct",
            ),
        )
        service.tutor.provider = provider
        with TestClient(app) as visitor:
            assert (
                visitor.post(base + "/tutor-turns", json=body, headers=MUTATION_HEADERS).status_code
                == 404
            )
        stale = {**body, "assignment_version": a["version"] + 1}
        assert (
            owner.post(base + "/tutor-turns", json=stale, headers=MUTATION_HEADERS).status_code
            == 409
        )
        assert not provider.calls
        response = owner.post(base + "/tutor-turns", json=body, headers=MUTATION_HEADERS)
        assert response.json()["status"] == "recovery" and leaked not in response.text
        assert (
            len(provider.calls) == 2
            and provider.data(0)["evidence"]["questions"][0]["prompt"] == q["prompt"]
        )
        assert not service.manifests.load(aid).manifest.tutor.exposures
        help_text = "Try comparing two different experimental conditions."
        provider.outputs.extend([plan(help_text, target_refs=[qid]), verdict(target_refs=[qid])])
        second = {
            **body,
            "turn_id": "retry",
            "expected_tutor_revision": response.json()["tutor_revision"],
        }
        released = owner.post(base + "/tutor-turns", json=second, headers=MUTATION_HEADERS).json()
        assert released["released_text"] == help_text
        assert (
            owner.post(base + "/tutor-turns", json=second, headers=MUTATION_HEADERS).json()[
                "status"
            ]
            == "duplicate"
        )
        assert len(provider.calls) == 4
        third = {
            **second,
            "turn_id": "again",
            "expected_tutor_revision": released["tutor_revision"],
        }
        provider.outputs.append("malformed")
        owner.post(base + "/tutor-turns", json=third, headers=MUTATION_HEADERS)
        evidence = provider.data(4)["evidence"]
        assert (
            evidence["exposures"][0]["assembled"] == help_text and not evidence["history_complete"]
        )


def test_draft_check_requires_recent_student_evidence_and_never_persists(tmp_path):
    settings = _settings(tmp_path / "objects")
    service = build_assignment_service(settings)
    with TestClient(create_app(settings=settings, assignment_service=service)) as owner:
        a = _create_sample(owner)
        aid, qid = a["assignment_id"], a["questions"][0]["question_id"]
        path = f"/api/v2/assignments/{aid}/questions/{qid}/guidance"
        quote = "Light helps the plant make sugar."
        body = {
            "assignment_version": a["version"],
            "history": [{"speaker": "student", "text": quote}],
            "draft_source_turn": 0,
            "proposed": quote,
        }
        for change in (
            {},
            {"proposed": "Invented by the tutor."},
            {"draft_source_turn": 2},
            {"history": [{"speaker": "claros", "text": quote}]},
            {"history": [{"speaker": "student", "text": quote, "uncertain": True}]},
        ):
            rejected = owner.post(path, json={**body, **change}, headers=MUTATION_HEADERS)
            assert rejected.status_code == 410 and quote not in rejected.text
        manifest = service.manifests.load(aid).manifest
        assert manifest.version == a["version"] and not manifest.questions[0].current_candidate
        assert quote not in manifest.model_dump_json()


def test_oversized_voice_context_preserves_the_typed_draft(tmp_path: Path) -> None:
    settings = _settings(tmp_path / "objects")
    issuer = CapturingIssuer()
    service = AssignmentApplicationService(
        settings=settings,
        store=LocalObjectStore(settings.local_storage_path),
        realtime_credential_issuer=issuer,  # type: ignore[arg-type]
    )
    with TestClient(create_app(settings=settings, assignment_service=service)) as owner:
        assignment = _create_sample(owner)
        assignment_id = assignment["assignment_id"]
        question_id = assignment["questions"][0]["question_id"]
        text = "z" * 8001
        saved = owner.post(
            f"/api/v2/assignments/{assignment_id}/questions/{question_id}/candidates",
            json={
                "assignment_version": assignment["version"],
                "text": text,
                "origin": "student_verbatim",
                "interaction": {"kind": "direct_typed"},
            },
            headers=MUTATION_HEADERS,
        )
        assert saved.status_code == 200
        response = owner.post(
            "/api/v2/realtime/client-secret",
            json={
                "assignment_id": assignment_id,
                "assignment_version": saved.json()["version"],
                "question_id": question_id,
                "offer_sdp": "v=0",
                "mode": "direct",
            },
            headers=MUTATION_HEADERS,
        )
        assert response.status_code == 503
        assert response.json()["error"]["code"] == "realtime_provider_unavailable"
        assert text not in response.text
        assert not issuer.calls
        manifest = service.manifests.load(assignment_id).manifest
        assert manifest.questions[0].current_candidate.exact_text == text


def test_credential_route_binds_owner_question_mode_version_expiry_and_rate_limit(
    tmp_path: Path,
) -> None:
    settings = _settings(
        tmp_path / "objects", realtime_rate_limit=2, transcription_scope_verified=True
    )
    clock = MutableClock()
    issuer = CapturingIssuer()
    service = AssignmentApplicationService(
        settings=settings,
        store=LocalObjectStore(settings.local_storage_path),
        now=clock,
        realtime_credential_issuer=issuer,  # type: ignore[arg-type]
    )
    app = create_app(settings=settings, assignment_service=service)

    with TestClient(app) as owner:
        created = owner.post(
            "/api/v2/assignments",
            data={"sample_id": "biology-short-answer"},
            headers=MUTATION_HEADERS,
        )
        assert created.status_code == 201, created.text
        assignment = created.json()
        block_response = owner.get(
            f"/api/v2/assignments/{assignment['assignment_id']}/pages/1/question-blocks"
        )
        assert block_response.status_code == 200, block_response.text
        by_text = {
            block["exact_text"]: block["block_id"] for block in block_response.json()["blocks"]
        }
        corrected = owner.patch(
            f"/api/v2/assignments/{assignment['assignment_id']}/question-setup",
            json={
                "assignment_version": assignment["version"],
                "operation": {
                    "kind": "replace",
                    "question_id": assignment["questions"][0]["question_id"],
                    "page_number": 1,
                    "block_ids": [
                        by_text["Why do plants need sunlight?"],
                        by_text["Use evidence from the lesson in one or two sentences."],
                    ],
                },
            },
            headers=MUTATION_HEADERS,
        )
        assert corrected.status_code == 200, corrected.text
        accepted = owner.patch(
            f"/api/v2/assignments/{assignment['assignment_id']}/question-setup",
            json={
                "assignment_version": corrected.json()["version"],
                "operation": {"kind": "accept"},
            },
            headers=MUTATION_HEADERS,
        )
        assert accepted.status_code == 200, accepted.text
        setup = accepted.json()
        body = {
            "assignment_id": assignment["assignment_id"],
            "assignment_version": setup["version"],
            "question_id": setup["questions"][0]["question_id"],
            "offer_sdp": "v=0",
            "mode": "guided",
        }

        body["context_epoch"] = _activate(owner, body)
        issued = owner.post("/api/v2/realtime/client-secret", json=body, headers=MUTATION_HEADERS)
        assert issued.status_code == 200, issued.text
        payload = issued.json()
        assert payload == {
            "version": setup["version"],
            "session_id": "sess_service_integration",
            "answer_sdp": "v=0 test answer",
            "expires_at": "2040-01-01T00:01:00Z",
            "model": "gpt-live-transcribe",
            "question_context": [],
        }

        context, safety_subject = issuer.calls[0]
        assert context is None  # Only the app may hold assignment, draft and source content.
        assert setup["questions"][0]["prompt"] == (
            "Why do plants need sunlight?\nUse evidence from the lesson in one or two sentences."
        )
        assert all(q["prompt"] not in issued.text for q in setup["questions"])
        assert safety_subject not in issued.text

        with TestClient(app) as intruder:
            denied = intruder.post(
                "/api/v2/realtime/client-secret", json=body, headers=MUTATION_HEADERS
            )
        assert denied.status_code == 404

        stale = owner.post(
            "/api/v2/realtime/client-secret",
            json={**body, "assignment_version": setup["version"] + 1},
            headers=MUTATION_HEADERS,
        )
        assert stale.status_code == 409
        assert stale.json()["error"]["code"] == "assignment_version_conflict"

        limited = owner.post("/api/v2/realtime/client-secret", json=body, headers=MUTATION_HEADERS)
        assert limited.status_code == 429
        assert limited.json()["error"]["code"] == "rate_limit_exceeded"

        clock.value += timedelta(days=1)
        expired = owner.post("/api/v2/realtime/client-secret", json=body, headers=MUTATION_HEADERS)
        assert expired.status_code == 404
        assert expired.json()["error"]["code"] == "assignment_not_found"

    assert len(issuer.calls) == 1


def test_realtime_rate_limit_is_independent_for_each_owner(tmp_path: Path) -> None:
    settings = _settings(
        tmp_path / "shared", realtime_rate_limit=13, transcription_scope_verified=True
    )
    issuer = CapturingIssuer()
    service = AssignmentApplicationService(
        settings=settings,
        store=LocalObjectStore(settings.local_storage_path),
        now=MutableClock(),
        realtime_credential_issuer=issuer,  # type: ignore[arg-type]
    )
    app = create_app(settings=settings, assignment_service=service)

    with TestClient(app) as first_owner, TestClient(app) as second_owner:
        for owner in (first_owner, second_owner):
            assignment_response = owner.post(
                "/api/v2/assignments",
                data={"sample_id": "biology-short-answer"},
                headers=MUTATION_HEADERS,
            )
            assert assignment_response.status_code == 201
            assignment = assignment_response.json()
            assignment_id = assignment["assignment_id"]
            setup_response = owner.patch(
                f"/api/v2/assignments/{assignment_id}/question-setup",
                json={"assignment_version": assignment["version"], "operation": {"kind": "accept"}},
                headers=MUTATION_HEADERS,
            )
            assert setup_response.status_code == 200
            payload = {
                "assignment_id": assignment_id,
                "assignment_version": setup_response.json()["version"],
                "question_id": assignment["questions"][0]["question_id"],
                "offer_sdp": "v=0",
                "mode": "guided",
            }
            payload["context_epoch"] = _activate(owner, payload)
            for _ in range(13):
                issued = owner.post(
                    "/api/v2/realtime/client-secret", json=payload, headers=MUTATION_HEADERS
                )
                assert issued.status_code == 200

        limited = second_owner.post(
            "/api/v2/realtime/client-secret", json=payload, headers=MUTATION_HEADERS
        )
        assert limited.status_code == 429
        assert limited.json()["error"]["code"] == "rate_limit_exceeded"
    assert len(issuer.calls) == 26
