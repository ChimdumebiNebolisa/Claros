"""Synthetic Realtime protocol and real owned assignment tests. No API access."""

import asyncio
import json
from threading import Event
from unittest.mock import AsyncMock, Mock

import pytest
from fastapi.testclient import TestClient
from pydantic import SecretStr

from backend.api.errors import ClarosError
from backend.main import create_app
from backend.realtime import speech
from backend.realtime.speech_budget import KEY, RESERVE, SpeechBudget
from backend.storage.errors import GenerationConflict
from backend.storage.local import LocalObjectStore
from backend.tests.integration.test_assignment_flow import _create_sample, _settings
from backend.tests.tutoring.test_engine import activate, turn
from backend.tutoring.models import TutorSpeech


class Socket:
    def __init__(self):
        self.sent = []
        self.events = [{"type": "session.created", "session": {"model": speech.MODEL}}]
        self.closed = False
        self.close_code = None

    async def send(self, message):
        msg = json.loads(message)
        self.sent.append(msg)
        if msg["type"] == "session.update":
            self.events.append(
                {"type": "session.updated", "session": {**msg["session"], "model": speech.MODEL}}
            )
        if msg["type"] == "response.create":
            rid = str(len(self.sent))
            self.events.extend(
                [
                    {"type": "response.created", "response": {"id": rid, "conversation_id": None}},
                    {"type": "response.output_audio.delta", "response_id": rid, "delta": "AQI="},
                    {
                        "type": "response.done",
                        "response": {
                            "id": rid,
                            "status": "completed",
                            "usage": {
                                "input_tokens": 110,
                                "output_tokens": 67,
                                "input_token_details": {"audio_tokens": 0},
                                "output_token_details": {"audio_tokens": 57, "text_tokens": 10},
                            },
                        },
                    },
                ]
            )

    async def recv(self):
        event = self.events.pop(0)
        if event["type"] == "response.created":
            rid = event["response"]["id"]
            item = {"id": rid + "-item", "role": "assistant"}
            self.events.insert(
                0, {"type": "response.output_item.added", "response_id": rid, "item": item}
            )
            self.events.insert(-1, {"type": "conversation.item.done", "item": item})
        return json.dumps(event)

    async def close(self):
        self.closed = True
        self.close_code = 1000


@pytest.fixture
def app(tmp_path, monkeypatch):
    settings = _settings(tmp_path).model_copy(
        update={
            "speech_budget_cents": 30,
            "openai_api_key": SecretStr("dummy"),
            "realtime_engine": "openai",
        }
    )
    result = create_app(settings=settings)
    result.state.assignment_service.tutor.provider = None
    result.state.socket = Socket()
    monkeypatch.setattr(speech, "connect", AsyncMock(return_value=result.state.socket))
    return result


def body(reply):
    return TutorSpeech.model_validate(reply.model_dump(include=set(TutorSpeech.model_fields)))


async def test_dispatch_only_current_committed_text(app):
    engine = app.state.assignment_service.tutor
    with TestClient(app) as client:
        a = _create_sample(client)
        cookie = client.cookies.get(engine.service.settings.owner_cookie_name)
        state = await activate(engine, cookie, a)
        aid, qid = a["assignment_id"], state.question_id
        t = turn(state, "Hi")
        reply = await engine.turn(aid, qid, t, cookie)
        assert reply.speech_receipt and not (await engine.turn(aid, qid, t, cookie)).speech_receipt
        release = body(reply)
        for change in [
            {"released_text": "other"},
            {"context_epoch": "other"},
            {"tutor_revision": 99},
            {"assignment_version": 99},
            {"turn_id": "other"},
        ]:
            with pytest.raises(ClarosError):
                await engine.render_speech(aid, qid, release.model_copy(update=change), cookie)
        with pytest.raises(ClarosError):
            await engine.render_speech(aid, qid, release, None)
        speech.connect.assert_not_called()
        url = f"/api/v2/assignments/{aid}/questions/{qid}/tutor-speech"
        kwargs = dict(
            json=release.model_dump(), headers={"Origin": engine.service.settings.public_origin}
        )
        r = client.post(url, **kwargs)
        assert r.content == b'"AQI="\ntrue\n' and "no-store" in r.headers["cache-control"]
        assert client.post(url, **kwargs).content == b"false\n"
        await activate(engine, cookie, a, 1)
        assert client.post(url, **kwargs).status_code == 409
        speech.connect.assert_called_once()
        state = await activate(engine, cookie, a)
        result = await engine.turn(aid, qid, turn(state, "My answer is 3.5 kg.", "next"), cookie)
        assert result.candidate and not result.speech_receipt
    assert app.state.socket.closed


async def test_isolated_reuse_interrupt_and_accounting(app):
    renderer = app.state.assignment_service.tutor.speech
    ws = app.state.socket
    scripts = ["Not 3.5 kg.", "Think of a hinge.", "I missed a word."]
    for i, text in enumerate(scripts):
        stream = renderer.stream("a", str(i), text, AsyncMock(return_value=True))
        assert await anext(stream) == b'"AQI="\n'
        assert ws.events[-1]["type"] == "response.done"
        if i == 2:
            await stream.aclose()
        else:
            assert [x async for x in stream] == [b"true\n"]
        await asyncio.gather(*renderer.cleanup)
    speech.connect.assert_called_once()
    assert ws.sent[0]["session"]["audio"]["input"]["turn_detection"] is None
    assert ws.sent[0]["session"]["tools"] == []
    assert ws.sent[-1] == {"type": "response.cancel", "response_id": "4"}
    assert ws.closed
    for msg, text in zip(ws.sent[1:-1], scripts, strict=True):
        assert msg["response"] == {
            "conversation": "none",
            "instructions": speech.DIRECTION,
            "max_output_tokens": speech.MAX_OUTPUT,
            "output_modalities": ["audio"],
            "input": [
                {
                    "type": "message",
                    "role": "user",
                    "content": [
                        {
                            "type": "input_text",
                            "text": json.dumps(text),
                        }
                    ],
                }
            ],
        }
    rows = json.loads(renderer.budget.store.read(KEY).data)
    assert len(rows) == 3 and not any(s in str(rows) for s in scripts)
    assert [e["charge"] for e in rows.values()] == [154660, 154660, RESERVE]
    assert list(rows.values())[-1]["status"] == "canceled"
    assert [e["reused"] for e in rows.values()] == [False, True, True]
    for entry in rows.values():
        assert 0 <= max(entry["setup_ms"], entry["reserve_ms"]) <= entry["startup_ms"]


@pytest.mark.parametrize("checks", [(False,), (True, False), (True, True)])
async def test_startup_timings_share_settlement_and_preserve_freshness(app, monkeypatch, checks):
    renderer = app.state.assignment_service.tutor.speech
    ws = app.state.socket
    update = Mock(wraps=renderer.budget.update)
    monkeypatch.setattr(renderer.budget, "update", update)
    now = 0
    monkeypatch.setattr(speech, "monotonic", lambda: now / 1000)
    recv = ws.recv

    async def timed_recv():
        nonlocal now
        if ws.events[0]["type"] == "response.output_audio.delta":
            now += 300
        return await recv()

    monkeypatch.setattr(ws, "recv", timed_recv)
    pending = iter(checks)

    async def current():
        nonlocal now
        now += 20 if not now else 40
        return next(pending)

    stream = renderer.stream("private-owner", "private-event", "private-script", current)
    parts = [part async for part in stream]
    await renderer.close()
    assert parts == ([b'"AQI="\n', b"true\n"] if all(checks) else [b"false\n"])
    assert sum(m["type"] == "response.create" for m in ws.sent) == int(checks[0])
    assert update.call_count == 2
    row = next(iter(json.loads(renderer.budget.store.read(KEY).data).values()))
    assert "private-" not in str(row)
    expected = {"setup_ms": 0, "reserve_ms": 0, "dispatch_check_ms": 20}
    if checks[0]:
        expected.update(first_ms=300, audio_check_ms=40)
    if all(checks):
        expected.update(startup_ms=360, elapsed_ms=340)
    else:
        assert row["charge"] == RESERVE and row["status"] == "failed"
    assert {k: v for k, v in row.items() if k.endswith("_ms")} == expected


async def test_fail_closed_and_no_retry(app):
    renderer = app.state.assignment_service.tutor.speech
    app.state.socket.events[0]["session"]["model"] = "different"
    for _ in range(2):
        assert [x async for x in renderer.stream("a", "id", "text", AsyncMock())] == [b"false\n"]
    await renderer.close()
    speech.connect.assert_called_once()
    assert app.state.socket.closed and not app.state.socket.sent
    assert (
        next(iter(json.loads(renderer.budget.store.read(KEY).data).values()))["charge"] == RESERVE
    )


@pytest.mark.parametrize("allowed", [True, False])
async def test_configure_overlaps_reservation_without_sending_script(app, monkeypatch, allowed):
    renderer = app.state.assignment_service.tutor.speech
    ws = app.state.socket
    configured = asyncio.Event()
    release = Event()
    update = renderer.budget.update
    configure = speech.configure

    def claim(key, result=None):
        if result is None:
            assert release.wait(5)
            if not allowed:
                return False
        return update(key, result)

    async def record_setup(socket):
        await configure(socket)
        configured.set()

    monkeypatch.setattr(renderer.budget, "update", claim)
    monkeypatch.setattr(speech, "configure", record_setup)
    current = AsyncMock(return_value=True)
    stream = renderer.stream("owner", "event", "PrivateMarker", current)
    pending = asyncio.create_task(anext(stream))
    try:
        await asyncio.wait_for(configured.wait(), 2)
        assert [msg["type"] for msg in ws.sent] == ["session.update"]
        assert "PrivateMarker" not in str(ws.sent)
        current.assert_not_called()
    finally:
        release.set()
    assert await pending == (b'"AQI="\n' if allowed else b"false\n")
    assert [chunk async for chunk in stream] == ([b"true\n"] if allowed else [])
    await renderer.close()
    assert current.await_count == (2 if allowed else 0)
    assert sum(msg["type"] == "response.create" for msg in ws.sent) == int(allowed)
    assert ws.closed and not renderer.active and not renderer.idle


async def test_cancel_during_setup_keeps_claim_and_closes_socket(app, monkeypatch):
    renderer = app.state.assignment_service.tutor.speech
    ws = app.state.socket
    setup = asyncio.Event()

    async def blocked(socket):
        setup.set()
        await asyncio.Event().wait()

    monkeypatch.setattr(speech, "configure", blocked)
    stream = renderer.stream("owner", "event", "Never send", AsyncMock())
    pending = asyncio.create_task(anext(stream))
    await asyncio.wait_for(setup.wait(), 2)
    async with asyncio.timeout(2):
        while not renderer.claimed:
            await asyncio.sleep(0.01)
    pending.cancel()
    with pytest.raises(asyncio.CancelledError):
        await pending
    await renderer.close()
    assert ws.closed and not ws.sent and not renderer.active and not renderer.cleanup
    row = next(iter(json.loads(renderer.budget.store.read(KEY).data).values()))
    assert row["charge"] == RESERVE and row["status"] == "canceled"
    replay = renderer.stream("owner", "event", "Never send", AsyncMock())
    assert [part async for part in replay] == [b"false\n"]
    speech.connect.assert_called_once()


async def test_idle_socket_closed_by_provider_is_replaced_before_dispatch(app):
    renderer = app.state.assignment_service.tutor.speech
    first, second = app.state.socket, Socket()
    speech.connect.side_effect = [first, second]
    for i, ws in enumerate((first, second)):
        stream = renderer.stream("a", str(i), "hello", AsyncMock(return_value=True))
        assert [chunk async for chunk in stream] == [b'"AQI="\n', b"true\n"]
        assert [msg["type"] for msg in ws.sent] == ["session.update", "response.create"]
        await ws.close()
    await renderer.close()
    assert speech.connect.call_count == 2


def test_warm_budget_skips_reads_but_always_claims_durably(tmp_path):
    store = Mock(wraps=LocalObjectStore(tmp_path))
    budget = SpeechBudget(store, 12)
    assert budget.update("first")
    assert budget.update("first", {"charge": 100, "status": "completed"})
    assert budget.update("second")
    assert store.read.call_count == 1
    assert store.create.call_count == 1 and store.compare_and_swap.call_count == 2
    assert not budget.update("second")
    assert store.read.call_count == 2
    assert not SpeechBudget(LocalObjectStore(tmp_path), 100).update("second")


def test_budget_refreshes_after_conflicting_claim_and_external_settlement(tmp_path):
    store = LocalObjectStore(tmp_path)
    first, second = SpeechBudget(store, 24), SpeechBudget(store, 24)
    assert first.update("a") and second.update("b")
    # The first instance still sees room but the second has filled it.
    assert not first.update("c")
    assert first.update("b", {"charge": 100, "status": "completed"})
    # The second instance still sees a full budget until it refreshes.
    assert second.update("c")
    entries = json.loads(store.read(KEY).data)
    assert set(entries) == {"a", "b", "c"}
    assert sum(entry["charge"] for entry in entries.values()) == 2 * RESERVE + 100


def test_warm_budget_never_grants_after_four_cas_conflicts(tmp_path):
    store = Mock(wraps=LocalObjectStore(tmp_path))
    budget = SpeechBudget(store, 24)
    assert budget.update("a")
    store.compare_and_swap.side_effect = GenerationConflict
    assert not budget.update("b")
    assert store.compare_and_swap.call_count == 4
    assert set(json.loads(store.read(KEY).data)) == {"a"}


async def test_parallel_reservation_and_restart(tmp_path):
    store = LocalObjectStore(tmp_path)
    budget = SpeechBudget(store, 12)
    claims = await asyncio.gather(*(asyncio.to_thread(budget.update, str(i)) for i in range(5)))
    assert sum(claims) == 1
    assert not SpeechBudget(LocalObjectStore(tmp_path), 12).update("another")
    assert not SpeechBudget(store, 100).update(str(claims.index(True)))
    assert not SpeechBudget(store, 0).update("another")


async def test_assessed_reply_is_only_speech_input_and_idle_expires(app, monkeypatch):
    from backend.tests.tutoring.test_semantics import Script, plan, verdict

    monkeypatch.setattr(speech, "IDLE_SECONDS", 0.05)
    engine = app.state.assignment_service.tutor
    with TestClient(app) as client:
        a = _create_sample(client)
        cookie = client.cookies.get(engine.service.settings.owner_cookie_name)
        state = await activate(engine, cookie, a)
        aid, qid = a["assignment_id"], state.question_id
        text = "Imagine two clocks. Which one would you check first?"
        engine.provider = Script(plan(text, target_refs=[qid]), verdict(target_refs=[qid]))
        request = turn(state, "Please give me an example. PrivateMarker")
        reply = await engine.turn(aid, qid, request, cookie)
        assert [stage for stage, _ in engine.provider.calls] == ["planner", "assessor"]
        assert reply.released_text == text and reply.speech_receipt
        speech.connect.assert_not_called()
        stream = await engine.render_speech(aid, qid, body(reply), cookie)
        assert [x async for x in stream] == [b'"AQI="\n', b"true\n"]
        assert app.state.socket.sent[-1] == json.loads(speech.request(text))
        assert "PrivateMarker" not in str(app.state.socket.sent)
        await asyncio.sleep(0.1)
        # This test runs the renderer directly on pytest's loop. Drain its
        # settlement tasks here before TestClient shuts down on its own loop.
        await asyncio.gather(*engine.speech.cleanup)
        assert app.state.socket.closed and not engine.speech.idle


async def test_reject_wrong_output_id_and_hold_unmetered_usage(app):
    renderer = app.state.assignment_service.tutor.speech
    stream = renderer.stream("owner", "event", "hi", AsyncMock(return_value=True))
    assert await anext(stream) == b'"AQI="\n'
    app.state.socket.events[0]["item"]["id"] = "unrelated"
    assert [chunk async for chunk in stream] == [b"false\n"]
    await renderer.close()
    row = next(iter(json.loads(renderer.budget.store.read(KEY).data).values()))
    assert row["status"] == "failed" and row["charge"] == RESERVE
    assert app.state.socket.sent[-1]["type"] == "response.cancel"


@pytest.mark.parametrize("socket_present", [True, False])
async def test_live_ack_only_records_learner_and_never_renders_twice(app, socket_present):
    from backend.realtime.live import Binding, Conversation

    engine = app.state.assignment_service.tutor
    with TestClient(app) as client:
        a = _create_sample(client)
        cookie = client.cookies.get(engine.service.settings.owner_cookie_name)
        state = await activate(engine, cookie, a)
        aid, qid = a["assignment_id"], state.question_id
        binding = Binding(
            assignment_id=aid,
            question_id=qid,
            context_epoch=state.context_epoch,
            assignment_version=state.assignment_version,
            mode="conversation",
        )
        session = Conversation(AsyncMock(), engine, binding, cookie)
        owner = (await engine._load(aid, cookie)).manifest.owner_hash
        engine.speech.sessions[owner] = session
        request = turn(state, "Could you make that example shorter?").model_copy(
            update={"modality": "voice_final"}
        )
        if socket_present:
            session.unclaimed.append(request.final_text)
        else:
            del engine.speech.sessions[owner]
            request = request.model_copy(update={"live_ack": True})
        stages = []
        reply = await engine.turn(aid, qid, request, cookie, timings=stages)
        assert reply.status == "released" and reply.receipt and not reply.speech_receipt
        assert reply.released_text == "" and reply.candidate is None
        assert "direct_live" in dict(stages) and "planner" not in dict(stages)
        assert not (await engine._load(aid, cookie)).manifest.tutor.exposures
        speech.connect.assert_not_called()
