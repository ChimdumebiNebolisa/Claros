"""Cross-boundary regression probes. Model output is simulated, API and PDF writes are real."""

import asyncio
import json
import logging
import re
from concurrent.futures import ThreadPoolExecutor
from threading import Event
from unittest.mock import AsyncMock, Mock

import pytest
from fastapi.testclient import TestClient

from backend.document import extract_physical_ir
from backend.main import create_app
from backend.telemetry import OperationalTelemetryMiddleware
from backend.tests.integration.test_assignment_flow import (
    MUTATION_HEADERS,
    _create_sample,
    _settings,
)
from backend.tests.tutoring.test_semantics import Script, plan, verdict


def _post(client, path, body, status=200):
    response = client.post(path, json=body, headers=MUTATION_HEADERS)
    assert response.status_code == status, response.text
    assert "no-store" in response.headers["cache-control"]
    return response.json()


def _activate(client, base, path):
    state = client.get(f"{base}/tutor-state").json()
    return _post(
        client,
        f"{path}/tutor-context",
        {
            "assignment_version": state["assignment_version"],
            "expected_tutor_revision": state["tutor_revision"],
        },
    )


@pytest.fixture
def case(tmp_path):
    app = create_app(settings=_settings(tmp_path / "objects"))
    with TestClient(app) as client:
        worksheet = _create_sample(client)
        base = f"/api/v2/assignments/{worksheet['assignment_id']}"
        path = f"{base}/questions/{worksheet['questions'][0]['question_id']}"
        yield client, app.state.assignment_service, base, path, _activate(client, base, path)


def _scope(state):
    return {
        "context_epoch": state["context_epoch"],
        "assignment_version": state["assignment_version"],
    }


def _turn(state, tid, text, **changes):
    return {
        **_scope(state),
        "expected_tutor_revision": state["tutor_revision"],
        "turn_id": tid,
        "modality": "typed",
        "final_text": text,
        **changes,
    }


def _assert_absent(tmp_path, caplog, marker):
    assert marker not in caplog.text
    for path in tmp_path.rglob("*"):
        if path.is_file():
            assert marker.encode() not in path.read_bytes(), path.name


def test_rt03_api_fault_cannot_escape_to_server_logs(tmp_path, caplog):
    caplog.set_level(logging.INFO)
    marker = "SYNTHETIC_FAILED_TURN"
    app = create_app(settings=_settings(tmp_path / "objects"))
    app.state.assignment_service.tutor.turn = AsyncMock(side_effect=RuntimeError(marker))
    path = "/api/v2/assignments/synthetic/questions/one/tutor-turns"
    state = {"assignment_version": 1, "tutor_revision": 2, "context_epoch": "context"}
    with TestClient(app, raise_server_exceptions=True) as client:
        response = client.post(path, json=_turn(state, "event", marker), headers=MUTATION_HEADERS)
    assert response.status_code == 500
    assert response.headers["cache-control"] == "private, no-store"
    assert response.headers["x-content-type-options"] == "nosniff"
    assert response.json()["error"]["code"] == "internal_error" and marker not in response.text
    (event,) = [
        json.loads(record.getMessage())
        for record in caplog.records
        if record.name == "claros.operations"
    ]
    assert event["error_code"] == "internal_error" and event["status"] == 500
    assert event["operation"] == "create_tutor_turn" and "synthetic" not in event["route_template"]
    _assert_absent(tmp_path, caplog, marker)


async def test_rt03_interrupted_stream_never_returns_second_response_or_raw_exception():
    scope = {"type": "http", "path": "/api/v2/assignments/sample/source", "method": "GET"}

    async def stream(_scope, _receive, send):
        await send({"type": "http.response.start", "status": 200, "headers": []})
        raise RuntimeError("SYNTHETIC_PRIVATE_ERROR")

    sent = AsyncMock()
    with pytest.raises(RuntimeError, match=r"^The API response was interrupted[.]$") as error:
        await OperationalTelemetryMiddleware(stream)(scope, AsyncMock(), sent)
    assert error.value.__context__ is None
    sent.assert_awaited_once()
    with pytest.raises(asyncio.CancelledError):
        await OperationalTelemetryMiddleware(AsyncMock(side_effect=asyncio.CancelledError))(
            scope, AsyncMock(), sent
        )
    sent.assert_awaited_once()


def test_rt01_rt03_rt08_delayed_review_cancel_cannot_cancel_newer_turn(case, tmp_path, caplog):
    client, service, base, path, state = case
    caplog.set_level(logging.INFO)
    marker = "SYNTHETIC_CANCELED_UTTERANCE"
    started = Event()

    class Pending:
        async def complete(self, **kwargs):
            started.set()
            await asyncio.sleep(30)

    service.tutor.provider = Pending()
    request = _turn(state, "later", f"How should I choose a relevant example? {marker}")
    cancel = f"{path}/tutor-context/cancel"
    with ThreadPoolExecutor(max_workers=1) as pool:
        pending = pool.submit(
            client.post, f"{path}/tutor-turns", json=request, headers=MUTATION_HEADERS
        )
        assert started.wait(5)
        duplicate = _post(client, f"{path}/tutor-turns", request)
        assert duplicate["status"] == "duplicate" and duplicate["reconciliation"] == "reserved"
        late = client.post(
            cancel, json={**_scope(state), "turn_id": None}, headers=MUTATION_HEADERS
        )
        active = client.get(f"{base}/tutor-state").json()
        if active["pending_turn_id"]:
            _post(client, cancel, {**_scope(state), "turn_id": "later"})
        result = pending.result(timeout=5).json()
    assert late.status_code == 409
    assert active["pending_turn_id"] == "later"
    assert result["status"] == "stale" and not result["released_text"]
    assert not client.get(base).json()["questions"][0]["candidate"]
    _assert_absent(tmp_path, caplog, marker)


class CheckedEcho:
    def __init__(self):
        self.stages = []

    async def complete(self, *, stage, request, timeout):
        self.stages.append(stage)
        evidence = json.loads(request["input"])["evidence"]
        targets = [evidence["question_id"]]
        if stage == "assessor":
            return json.dumps(verdict(target_refs=targets))
        current = evidence["learners"][-1]
        return json.dumps(
            plan(
                target_refs=targets,
                proposed_visible_segments=[
                    {"kind": "tutor_origin", "text": "You said "},
                    {
                        "kind": "learner_echo",
                        "event_id": current["event_id"],
                        "span_start": 0,
                        "span_end": len(current["text"]),
                    },
                ],
            )
        )


def test_rt01_rt03_rt04_echo_receipt_omission_and_stale_replay(case, tmp_path, caplog):
    client, service, base, path, state = case
    service.tutor.provider = echo = CheckedEcho()
    caplog.set_level(logging.INFO)
    marker = "SYNTHETIC_PRIVATE_FRAGMENT"
    first = _turn(state, "first", f"I think \U0001f393 e\u0301 {marker} changes in light.")
    route = f"{path}/tutor-turns"
    result = _post(client, route, first)
    assert result["released_text"] == "You said " + first["final_text"]
    duplicate = _post(client, route, first)
    assert duplicate["status"] == "duplicate"
    assert duplicate["released_text"] == result["released_text"]
    assert duplicate["receipt"] == result["receipt"]
    evidence = {
        "event_id": result["event_id"],
        "text": first["final_text"],
        "receipt": result["receipt"],
    }
    next_turn = _turn(result, "next", "Could you explain the idea again?")
    _post(
        client,
        route,
        {**next_turn, "verified_student_history": [{**evidence, "text": "I said something else."}]},
        409,
    )
    incomplete = _post(client, route, next_turn)
    assert incomplete["history_incomplete"] and incomplete["status"] == "recovery"
    assert echo.stages == ["planner", "assessor"]
    assert not _post(client, route, first)["released_text"]
    restored = _post(
        client,
        route,
        _turn(
            incomplete,
            "third",
            "Could you check my explanation?",
            verified_student_history=[
                evidence,
                {
                    "event_id": incomplete["event_id"],
                    "text": next_turn["final_text"],
                    "receipt": incomplete["receipt"],
                },
            ],
        ),
    )
    assert not restored["history_incomplete"] and restored["status"] == "released"
    assert echo.stages == ["planner", "assessor"] * 2
    assert marker not in client.get(base).text
    _assert_absent(tmp_path, caplog, marker)


def test_turn_timings_contain_only_durations_and_no_duplicate_dispatch(case, monkeypatch):
    client, service, _, path, state = case
    targets = [state["question_id"]]
    service.tutor.provider = Script(plan(target_refs=targets), verdict(target_refs=targets))
    recheck = Mock(wraps=service._require_owner)
    monkeypatch.setattr(service, "_require_owner", recheck)
    reads = Mock(wraps=service.manifests.load)
    monkeypatch.setattr(service.manifests, "load", reads)
    body = _turn(state, "timed", "Could you explain that with an example?", modality="voice_final")
    route = f"{path}/tutor-turns"
    result = client.post(route, json=body, headers=MUTATION_HEADERS)
    assert result.json()["status"] == "released"
    assert reads.call_count == 1
    assert recheck.call_count == 2
    assert re.fullmatch(
        r"load;dur=\d+, context;dur=\d+, reserve;dur=\d+, "
        r"live_missing;dur=0, planner;dur=\d+, assessor;dur=\d+, commit;dur=\d+",
        result.headers["server-timing"],
    )
    replay = client.post(route, json=body, headers=MUTATION_HEADERS)
    assert replay.json()["status"] == "duplicate"
    assert "server-timing" not in replay.headers


def test_other_worker_cancel_before_voice_commit_rejects_the_reserved_generation(case):
    client, service, base, path, state = case
    targets = [state["question_id"]]
    body = _turn(state, "racing", "Could you explain that with an example?", modality="voice_final")

    # Another worker cannot directly interrupt this worker's in-memory task.
    with TestClient(create_app(settings=service.settings)) as other:
        other.cookies.update(client.cookies)

        class CancelBeforeCommit(Script):
            async def complete(self, *, stage, request, timeout):
                if stage == "assessor":
                    _post(
                        other,
                        f"{path}/tutor-context/cancel",
                        {**_scope(state), "turn_id": "racing"},
                    )
                return await super().complete(stage=stage, request=request, timeout=timeout)

        service.tutor.provider = CancelBeforeCommit(
            plan(target_refs=targets), verdict(target_refs=targets)
        )
        result = _post(client, f"{path}/tutor-turns", body)
        assert [stage for stage, _ in service.tutor.provider.calls] == ["planner", "assessor"]
        assert result["status"] == "stale"
        assert not result.get("released_text") and not result.get("speech_receipt")
        assert not client.get(f"{base}/tutor-state").json()["pending_turn_id"]


def test_rt03_rt04_failure_bodies_and_unreleased_proposals_are_not_retained(case, tmp_path, caplog):
    client, service, base, path, state = case
    caplog.set_level(logging.INFO)
    marker = "SYNTHETIC_REJECTED_CONTENT"
    targets = [state["question_id"]]
    service.tutor.provider = fake = Script(
        TimeoutError(marker),
        f"malformed {marker}",
        plan(marker, target_refs=targets),
        verdict(target_refs=targets, retention_safe=False),
    )
    route = f"{path}/tutor-turns"
    invalid = _post(client, route, _turn(state, "x", marker, assistant_history=[marker]), 422)
    assert marker not in json.dumps(invalid)
    for n in range(3):
        state = _post(client, route, _turn(state, f"event{n}", "Explain this in another way."))
        assert state["status"] == "recovery" and not state["candidate"]
        assert marker not in json.dumps(state)
    assert not fake.outputs
    assert marker not in client.get(base).text
    _assert_absent(tmp_path, caplog, marker)


def test_rt05_rt15_unverified_transcription_and_legacy_voice_claims_fail_closed(case):
    client, service, base, path, state = case
    service.realtime_credential_issuer = issuer = AsyncMock()
    assert not client.get(f"{base}/tutor-state").json()["voice_available"]
    blocked = _post(
        client,
        "/api/v2/realtime/client-secret",
        {
            **_scope(state),
            "assignment_id": base.rsplit("/", 1)[1],
            "question_id": state["question_id"],
            "offer_sdp": "v=0",
            "mode": "conversation",
        },
        503,
    )
    assert blocked["error"]["code"] == "realtime_provider_unavailable"
    assert not issuer.mock_calls
    legacy = _post(
        client,
        f"{path}/guidance",
        {
            "assignment_version": state["assignment_version"],
            "proposed": "This client-generated answer must not be published.",
            "history": [{"speaker": "student", "text": "Can you help?"}],
        },
        410,
    )
    assert legacy["error"]["code"] == "tutor_turn_required"
    for kind, fields in (
        ("direct_voice", {"normalization": "none"}),
        ("guided_final", {"input": "voice"}),
    ):
        _post(
            client,
            f"{path}/candidates",
            {
                **_scope(state),
                "origin": "student_verbatim"
                if kind == "direct_voice"
                else "student_after_guidance",
                "text": "Unverified voice answer.",
                "interaction": {
                    "kind": kind,
                    "realtime_session_id": "unverified",
                    "source_turn_ids": ["unverified"],
                    **fields,
                },
            },
            422,
        )
    assert client.get(base).json()["version"] == state["assignment_version"]
    assert not client.get(base).json()["questions"][0]["candidate"]


def _review(client, path, state):
    draft = _post(
        client, f"{path}/tutor-turns", _turn(state, "compose", "Write: It is NOT 2.5 kg.")
    )
    candidate = draft["candidate"]
    assert candidate["text"] == "It is NOT 2.5 kg."
    request = {
        **_scope(draft),
        "candidate_id": candidate["candidate_id"],
        "candidate_version": candidate["candidate_version"],
    }
    review = _post(client, f"{path}/review", request)
    assert review["candidate"]["text"] == candidate["text"]
    return {
        **request,
        "assignment_version": review["version"],
        "review_token": review["review_token"],
    }


def test_rt02_rt08_exact_phrase_in_chat_never_confirms_and_review_cancel_revokes(case):
    client, _, base, path, state = case
    confirm = _review(client, path, state)
    active = client.get(f"{base}/tutor-state").json()
    for uncertain in (True, False):
        active = _post(
            client,
            f"{path}/tutor-turns",
            _turn(
                active,
                f"speech{int(uncertain)}",
                "Use this exact answer",
                modality="voice_final",
                uncertain=uncertain,
            ),
        )
        if uncertain:
            assert active["status"] == "clarify"
        else:
            assert active["action"] == "review"
        assert not client.get(base).json()["questions"][0]["confirmed_answer"]
    _post(
        client,
        f"{path}/tutor-context/cancel",
        {**_scope(active), "turn_id": None, "review_token": confirm["review_token"]},
    )
    _post(client, f"{path}/confirm", confirm, 409)
    assert not client.get(base).json()["questions"][0]["confirmed_answer"]


def test_rt08_late_review_cancel_cannot_invalidate_newer_review(case):
    client, _, _, path, state = case
    first = _review(client, path, state)
    second = _post(
        client, f"{path}/review", {k: v for k, v in first.items() if k != "review_token"}
    )
    assert first["review_token"] != second["review_token"]
    _post(client, f"{path}/confirm", first, 409)
    for token in (None, first["review_token"]):
        _post(
            client,
            f"{path}/tutor-context/cancel",
            {**_scope(first), "turn_id": None, "review_token": token},
            409,
        )
    confirmed = _post(client, f"{path}/confirm", {**first, "review_token": second["review_token"]})
    assert confirmed["confirmed_answer"]["exact_text"] == "It is NOT 2.5 kg."


def test_rt08_rt22_changed_epoch_rejects_old_review_and_unrelated_user(case):
    client, _, base, path, state = case
    confirm = _review(client, path, state)
    with TestClient(client.app) as stranger:
        assert stranger.get(f"{base}/tutor-state").status_code == 404
        _post(stranger, f"{path}/confirm", confirm, 404)
    second = client.get(base).json()["questions"][1]["question_id"]
    active = _activate(client, base, f"{base}/questions/{second}")
    assert active["context_epoch"] != confirm["context_epoch"]
    assert active["question_id"] == second
    _post(client, f"{path}/confirm", confirm, 409)
    back = _activate(client, base, path)
    _post(client, f"{path}/confirm", {**confirm, **_scope(back)}, 409)
    questions = client.get(base).json()["questions"]
    assert not any(q["confirmed_answer"] for q in questions)
    assert questions[0]["candidate"]["candidate_id"] == confirm["candidate_id"]
    assert not questions[1]["candidate"]


def test_rt06_rt14_pending_revision_requires_choice_and_cannot_replace_approved_pdf(case):
    client, service, base, path, state = case
    source = client.get(f"{base}/source").content
    assert source.startswith(b"%PDF-")
    targets = [state["question_id"]]
    service.tutor.provider = Script(plan(target_refs=targets), verdict(target_refs=targets))
    help_turn = _post(
        client, f"{path}/tutor-turns", _turn(state, "example", "Give me another example.")
    )
    assert help_turn["status"] == "released"
    aid = base.rsplit("/", 1)[1]
    exposures = service.manifests.load(aid).manifest.tutor.exposures
    assert len(exposures) == 1 and exposures[0].event_id == help_turn["event_id"]
    confirmation = _review(client, path, help_turn)
    result = _post(client, f"{path}/confirm", confirmation)
    assert result["confirmed_answer"]["exact_text"] == "It is NOT 2.5 kg."
    active = client.get(f"{base}/tutor-state").json()
    revised = _post(
        client,
        f"{path}/candidates",
        {
            **_scope(active),
            "text": "UNREVIEWED 8.9 kg.",
            "origin": "student_edited",
            "interaction": {
                "kind": "student_edit",
                "prior_candidate_id": confirmation["candidate_id"],
                "prior_candidate_version": confirmation["candidate_version"],
            },
        },
    )
    assert revised["candidate"]["text"] == "UNREVIEWED 8.9 kg."
    export = {
        **_scope(active),
        "assignment_version": revised["version"],
        "idempotency_key": "red-team-export-selection",
    }
    for selection in ([], ["incorrect"]):
        failure = _post(
            client, f"{base}/exports", {**export, "retain_confirmation_ids": selection}, 409
        )
        assert failure["error"]["code"] == "pending_revision"
    exported = _post(
        client,
        f"{base}/exports",
        {**export, "retain_confirmation_ids": [result["confirmation_id"]]},
        201,
    )
    pdf = client.get(exported["download_url"])
    assert pdf.status_code == 200
    text = "\n".join(
        block.text
        for page in extract_physical_ir(pdf.content).pages
        for block in page.blocks
        if block.text is not None
    )
    assert "It is NOT 2.5 kg." in text and "UNREVIEWED" not in text
    assert client.get(f"{base}/source").content == source
    restarted = create_app(settings=service.settings)
    assert (
        restarted.state.assignment_service.manifests.load(aid).manifest.tutor.exposures == exposures
    )
    with TestClient(restarted) as refreshed:
        refreshed.cookies.update(client.cookies)
        assert refreshed.get(exported["download_url"]).content == pdf.content
        assert refreshed.get(f"{base}/source").content == source
