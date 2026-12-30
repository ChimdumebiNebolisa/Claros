"""Headless tests using real assignment authority and generation-checked storage."""

import asyncio
from datetime import timedelta
from unittest.mock import AsyncMock, Mock

import pytest
from fastapi.testclient import TestClient

from backend.api.errors import ClarosError
from backend.api.models import CandidateOrigin, CandidateRequest, StudentEditInteraction
from backend.main import create_app
from backend.tests.integration.test_assignment_flow import _create_sample, _settings
from backend.tutoring.models import TutorActivation, TutorCancel, TutorTurn


@pytest.fixture
def worksheet(tmp_path):
    settings = _settings(tmp_path / "store")
    app = create_app(settings=settings)
    with TestClient(app) as client:
        a = _create_sample(client)
        service = app.state.assignment_service
        yield service, client.cookies.get(settings.owner_cookie_name), a


def turn(state, text, tid="transport1", **extra):
    return TutorTurn(
        context_epoch=state.context_epoch,
        turn_id=tid,
        assignment_version=state.assignment_version,
        expected_tutor_revision=state.tutor_revision,
        final_text=text,
        modality="typed",
        **extra,
    )


async def activate(engine, cookie, a, index=0):
    aid = a["assignment_id"]
    state = await engine.state(aid, cookie)
    return await engine.activate(
        aid,
        a["questions"][index]["question_id"],
        TutorActivation(
            assignment_version=state.assignment_version,
            expected_tutor_revision=state.tutor_revision,
        ),
        cookie,
    )


@pytest.mark.parametrize("linked", [False, True])
async def test_loads_ir_only_for_linked_sources_across_all_questions(
    worksheet, monkeypatch, linked
):
    service, cookie, a = worksheet
    aid = a["assignment_id"]
    observed = service.manifests.load(aid)
    # The active question has no source. Other questions may still depend on the IR.
    questions = tuple(
        q if linked and i else q.model_copy(update={"context_block_ids": ()})
        for i, q in enumerate(observed.manifest.questions)
    )
    service.manifests.compare_and_swap(
        observed, observed.manifest.model_copy(update={"questions": questions})
    )
    state = await activate(service.tutor, cookie, a)
    load = Mock(wraps=service._load_ir)
    decide = AsyncMock(wraps=service.tutor._decision)
    monkeypatch.setattr(service, "_load_ir", load)
    monkeypatch.setattr(service.tutor, "_decision", decide)
    result = await service.tutor.turn(aid, state.question_id, turn(state, "Hello"), cookie)
    assert result.status == "released"
    assert load.call_count == int(linked)
    tasks = decide.await_args.args[1].questions
    assert [(t.question_id, t.prompt, t.directions, t.source) for t in tasks] == [
        (q.question_id, q.exact_prompt, q.instruction, q.instruction if linked and i else None)
        for i, q in enumerate(questions)
    ]


@pytest.mark.parametrize(
    ("words", "action", "reply"),
    [
        ("Can you hear me?", "respond", "Yes, I heard you. Take your time."),
        ("I will type.", "focus_message", "Sure, you can type here."),
        (
            "I want to write it by myself.",
            "focus_answer",
            "Of course. Take your time. I'm here if you need me.",
        ),
    ],
)
async def test_spoken_control_commits_once_and_replays_receipt(
    worksheet, monkeypatch, words, action, reply
):
    service, cookie, a = worksheet
    engine = service.tutor
    state = await activate(engine, cookie, a)
    aid, qid = a["assignment_id"], state.question_id
    request = turn(state, words).model_copy(update={"modality": "voice_final"})
    save = AsyncMock(wraps=engine._save)
    monkeypatch.setattr(engine, "_save", save)
    first = await engine.turn(aid, qid, request, cookie)
    assert first.action == action and first.released_text == reply
    assert first.receipt and first.status == "released"
    second = await engine.turn(aid, qid, request, cookie)
    assert second.status == "duplicate" and second.receipt == first.receipt
    assert not second.speech_receipt and not second.pending_turn_id
    save.assert_awaited_once()


async def test_interrupted_spoken_edit_returns_only_its_current_draft(worksheet):
    service, cookie, a = worksheet
    engine = service.tutor
    state = await activate(engine, cookie, a)
    aid, qid = a["assignment_id"], state.question_id
    request = turn(state, "My answer is not 2.5 kg.").model_copy(update={"modality": "voice_final"})
    saved = await engine.turn(aid, qid, request, cookie)
    assert saved.candidate and saved.assignment_version == state.assignment_version + 1
    replay = await engine.turn(aid, qid, request, cookie)
    assert replay.status == "duplicate" and replay.receipt == saved.receipt
    assert replay.latest_turn_id == request.turn_id and replay.candidate == saved.candidate
    assert replay.speech_receipt is None and replay.released_text is None
    assert service.manifests.load(aid).manifest.questions[0].candidate_sequence == 1

    # A later direct save advances the document without a new tutor turn.
    updated = await service.create_candidate(
        assignment_id=aid,
        question_id=qid,
        owner_cookie=cookie,
        body=CandidateRequest(
            assignment_version=saved.assignment_version,
            context_epoch=state.context_epoch,
            origin=CandidateOrigin.STUDENT_EDITED,
            text="Updated by hand.",
            interaction=StudentEditInteraction(
                kind="student_edit",
                prior_candidate_id=saved.candidate.candidate_id,
                prior_candidate_version=saved.candidate.candidate_version,
            ),
        ),
    )
    assert updated.version == saved.assignment_version + 1
    stale = await engine.turn(aid, qid, request, cookie)
    assert stale.tutor_revision == saved.tutor_revision
    assert stale.latest_turn_id != request.turn_id and stale.candidate is None


async def test_direct_and_lost_response_on_restart(worksheet):
    service, cookie, a = worksheet
    state = await activate(service.tutor, cookie, a)
    aid, qid = a["assignment_id"], state.question_id
    request = turn(state, "My answer is not 2.5 kg.")
    result = await service.tutor.turn(aid, qid, request, cookie)
    assert result.candidate.text == "not 2.5 kg." and result.receipt
    assert result.assignment_version == a["version"] + 1
    fresh = create_app(settings=service.settings).state.assignment_service
    duplicate = await fresh.tutor.turn(aid, qid, request, cookie)
    assert duplicate.status == "duplicate" and duplicate.receipt == result.receipt
    assert duplicate.reconciliation == "unrecoverable"
    for changed in (
        {"final_text": "different"},
        {"explicit_intent": "help"},
        {"modality": "voice_final"},
    ):
        with pytest.raises(ClarosError):
            await fresh.tutor.turn(aid, qid, request.model_copy(update=changed), cookie)
    with pytest.raises(ClarosError):
        await fresh.tutor.turn(aid, a["questions"][1]["question_id"], request, cookie)
    m = fresh.manifests.load(aid).manifest
    assert m.questions[0].candidate_sequence == 1 and not m.questions[0].confirmed_answer
    assert m.questions[1].current_candidate is None and len(m.tutor.events) == 1


class Waiting:
    def __init__(self):
        self.calls = 0
        self.started = asyncio.Event()

    async def complete(self, **kwargs):
        self.calls += 1
        self.started.set()
        await asyncio.sleep(30)


async def test_slow_voice_turn_recovers_without_reclaim_or_unchecked_content(worksheet):
    service, cookie, a = worksheet
    engine = service.tutor
    engine.provider = Waiting()
    state = await activate(engine, cookie, a)
    aid, qid = a["assignment_id"], state.question_id
    request = turn(state, "Could you give an example?").model_copy(
        update={"modality": "voice_final"}
    )
    result = await engine.turn(aid, qid, request, cookie)
    assert result.status == "recovery" and result.released_text and result.receipt
    assert not result.pending_turn_id and not result.candidate and not engine.running
    assert not service.manifests.load(aid).manifest.tutor.exposures
    followup = await engine.turn(aid, qid, turn(result, "Hello", tid="transport2"), cookie)
    assert followup.status == "released" and followup.released_text


@pytest.mark.parametrize("action", ["cancel", "navigate", "expire"])
async def test_tab_race_and_pending_retry(worksheet, action):
    service, cookie, a = worksheet
    engine = service.tutor
    provider = Waiting()
    engine.provider = provider
    state = await activate(engine, cookie, a)
    aid, qid = a["assignment_id"], state.question_id
    request = turn(state, "Could you give an example? syntheticPrivateMarker")
    task = asyncio.create_task(engine.turn(aid, qid, request, cookie))
    await asyncio.wait_for(provider.started.wait(), 4)
    retry = await engine.turn(aid, qid, request, cookie)
    assert (
        retry.status == "duplicate" and retry.reconciliation == "reserved" and provider.calls == 1
    )
    if action == "cancel":
        await engine.cancel(
            aid,
            qid,
            TutorCancel(
                assignment_version=a["version"],
                context_epoch=state.context_epoch,
                turn_id=request.turn_id,
            ),
            cookie,
        )
    elif action == "navigate":
        other = await activate(engine, cookie, a, 1)
        assert (
            other.question_id == a["questions"][1]["question_id"]
            and other.context_epoch != state.context_epoch
        )
    else:
        fixed = service._now() + timedelta(seconds=11)
        service._now = lambda: fixed
        retry = await engine.turn(aid, qid, request, cookie)
        assert retry.reconciliation == "expired"
    out = await asyncio.wait_for(task, 4)
    assert out.status == "stale" and not out.released_text
    m = service.manifests.load(aid).manifest
    assert "syntheticPrivateMarker" not in m.model_dump_json()
    assert not any(q.current_candidate for q in m.questions)
    assert m.tutor.pending is None and not m.tutor.exposures
