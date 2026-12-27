"""Exercise the authorized Realtime credential route through the real service."""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from pathlib import Path
from unittest.mock import AsyncMock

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
from backend.realtime.guidance import GuidanceAssessment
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
    calls: list[tuple[RealtimeSessionContext, str]] = field(default_factory=list)

    async def issue(
        self, *, context: RealtimeSessionContext, safety_subject: str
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


def test_guidance_route_uses_owned_verified_source_and_withholds_leaked_text(
    tmp_path: Path,
) -> None:
    settings = _settings(tmp_path / "objects")
    assessor = AsyncMock()
    assessor.assess.return_value = GuidanceAssessment(
        disclosure="complete", sound=True, useful=True, preserves_student_work=False
    )
    service = AssignmentApplicationService(
        settings=settings,
        store=LocalObjectStore(settings.local_storage_path),
        guidance_assessor=assessor,
    )
    app = create_app(settings=settings, assignment_service=service)
    with TestClient(app) as owner:
        assignment = _create_sample(owner)
        question = assignment["questions"][0]
        path = f"/api/v2/assignments/{assignment['assignment_id']}/questions"
        path += f"/{question['question_id']}/guidance"
        body = {
            "assignment_version": assignment["version"],
            "history": [{"speaker": "student", "text": "Can you give me a short hint?"}],
            "proposed": "Sunlight supplies energy for photosynthesis.",
        }
        with TestClient(app) as visitor:
            assert visitor.post(path, json=body, headers=MUTATION_HEADERS).status_code == 404
        stale = {**body, "assignment_version": assignment["version"] + 1}
        assert owner.post(path, json=stale, headers=MUTATION_HEADERS).status_code == 409
        response = owner.post(path, json=body, headers=MUTATION_HEADERS)
        assert response.status_code == 200, response.text
        assert response.json()["outcome"] == "redirected"
        assert body["proposed"] not in response.text
        assessor.assess.assert_awaited_once()
        assert assessor.assess.call_args.kwargs["question"] == question["prompt"]
        assert assessor.assess.call_args.kwargs["released_guidance"] == ()

        # A freshly loaded worksheet has no copy of the earlier reply.
        next_body = {
            **body,
            "history": [{"speaker": "student", "text": "Where should I start?"}],
        }
        next_response = owner.post(path, json=next_body, headers=MUTATION_HEADERS)
        assert next_response.status_code == 200, next_response.text
        assert next_response.json()["text"] != response.json()["text"]
        assert assessor.assess.call_args.kwargs["released_guidance"] == (response.json()["text"],)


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
                "mode": "direct",
            },
            headers=MUTATION_HEADERS,
        )
        assert response.status_code == 503
        assert response.json()["error"]["code"] == "realtime_configuration_invalid"
        assert text not in response.text
        assert not issuer.calls
        manifest = service.manifests.load(assignment_id).manifest
        assert manifest.questions[0].current_candidate.exact_text == text


def test_credential_route_binds_owner_question_mode_version_expiry_and_rate_limit(
    tmp_path: Path,
) -> None:
    settings = _settings(tmp_path / "objects", realtime_rate_limit=2)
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
            "mode": "guided",
        }

        issued = owner.post("/api/v2/realtime/client-secret", json=body, headers=MUTATION_HEADERS)
        assert issued.status_code == 200, issued.text
        payload = issued.json()
        assert payload == {
            "version": setup["version"],
            "session_id": "sess_service_integration",
            "client_secret": "ek_service_integration",
            "expires_at": "2040-01-01T00:01:00Z",
            "model": "gpt-realtime-2.1",
            "question_context": [],
        }

        context, safety_subject = issuer.calls[0]
        assert context.assignment_id == assignment["assignment_id"]
        assert context.assignment_version == setup["version"]
        assert context.question_id == setup["questions"][0]["question_id"]
        assert context.mode == "guided"
        assert context.exact_question == setup["questions"][0]["prompt"]
        assert context.exact_question == (
            "Why do plants need sunlight?\nUse evidence from the lesson in one or two sentences."
        )
        assert [item.exact_question for item in context.available_questions] == [
            item["prompt"] for item in setup["questions"]
        ]
        assert context.current_candidate is None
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


def test_realtime_service_limit_is_shared_by_owners(tmp_path: Path) -> None:
    settings = _settings(tmp_path / "shared", realtime_rate_limit=20)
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
                "mode": "guided",
            }
            for _ in range(6):
                issued = owner.post(
                    "/api/v2/realtime/client-secret", json=payload, headers=MUTATION_HEADERS
                )
                assert issued.status_code == 200

        limited = second_owner.post(
            "/api/v2/realtime/client-secret", json=payload, headers=MUTATION_HEADERS
        )
        assert limited.status_code == 429
        assert limited.json()["error"]["code"] == "rate_limit_exceeded"
    assert len(issuer.calls) == 12
