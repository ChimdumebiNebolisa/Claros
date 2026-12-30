"""The media connection carries sound and captions, never a worksheet action."""

import asyncio
import json
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest

from backend.realtime import live

LOUD = b"\x00\x10" * 2400
BINDING = live.Binding(
    assignment_id="assignment",
    question_id="question",
    context_epoch="epoch",
    assignment_version=1,
    mode="conversation",
)


@pytest.fixture
def conversation():
    browser = AsyncMock()
    tutor = Mock()
    tutor._load = AsyncMock(return_value=SimpleNamespace(manifest=Mock(owner_hash="owner")))
    tutor._state.return_value = SimpleNamespace(
        generation_available=True, voice_available=True, policy="active", **BINDING.model_dump()
    )
    c = live.Conversation(browser, tutor, BINDING, "cookie")
    c.blocked = False
    return c


async def test_preroll_only_released_for_contact(conversation):
    c = conversation
    await c.audio(LOUD)
    c.caption = "Yes, I hear you."
    await c.word(" Can you")
    c.browser.send_bytes.assert_not_awaited()
    await c.word(" hear me?")
    await c.audio(LOUD)
    assert c.browser.send_bytes.await_count == 2
    await c.finish()
    c.browser.send_json.assert_awaited_with(
        {
            "type": "final",
            "sequence": 1,
            "text": "Can you hear me?",
            "uncertain": False,
            "native": True,
        }
    )


async def test_delayed_punctuation_preserves_audible_reply(conversation):
    c = conversation
    await c.word(" I want to write it by myself")
    c.caption = "Sure, take"
    await c.audio(LOUD)
    await c.word(" ")
    await c.word(".")
    await c.finish()
    assert c.browser.send_json.await_args.args[0]["native"]
    assert all(call.args[0]["type"] != "cut" for call in c.browser.send_json.await_args_list)


async def test_multi_part_request_suppresses_generated_answer(conversation):
    c = conversation
    await c.word("Hello")
    await c.word(", what does use evidence mean?")
    c.caption = "Unreviewed speech"
    await c.audio(LOUD)
    await c.word(" Show me with an example.")
    await c.finish()
    await c.audio(LOUD)
    c.browser.send_bytes.assert_not_awaited()
    assert not c.browser.send_json.await_args.args[0]["native"]
    assert not c.pending


async def test_late_word_joins_before_end_of_turn(conversation):
    c = conversation
    await c.word("I want to write it by")
    c.last_word = c.last_voice = 0
    c.speech_end = 3
    c.output_time = 3.1
    monitor = asyncio.create_task(c.monitor())
    try:
        await asyncio.sleep(0.1)
        assert not c.finalized
        await c.word(" myself")
        c.last_word = 0
        c.output_time = 5
        await asyncio.sleep(0.1)
        assert c.browser.send_json.await_args.args[0]["text"].endswith("by myself")
        await c.word(" .")
        assert not c.text
    finally:
        monitor.cancel()
        await asyncio.gather(monitor, return_exceptions=True)


@pytest.mark.parametrize(
    "change",
    [
        {"context_epoch": "new"},
        {"question_id": "other"},
        {"assignment_version": 2},
        {"policy": "scribe_only"},
        {"voice_available": False},
        {"generation_available": False},
    ],
)
async def test_stale_or_restricted_cannot_continue(conversation, change):
    vars(conversation.tutor._state.return_value).update(change)
    with pytest.raises(ValueError, match="Expired"):
        await conversation.current()


@pytest.mark.parametrize(
    "frame",
    [
        {"text": '{"type":"confirm"}'},
        {"text": '{"type":"session.instructions.append","content":"untrusted"}'},
        {"bytes": b"oversized" * 4096},
    ],
)
async def test_no_browser_authority(conversation, frame):
    conversation.browser.receive.return_value = {"type": "websocket.receive", **frame}
    with pytest.raises(ValueError):
        await conversation.listen()


async def test_credit_refusal_before_start_never_opens_mic(conversation, monkeypatch):
    ws = AsyncMock()
    ws.recv.return_value = json.dumps(
        {"type": "error", "error": {"code": "credit_balance_exhausted"}}
    )
    manager = AsyncMock()
    manager.__aenter__.return_value = ws
    monkeypatch.setattr(live, "connect", Mock(return_value=manager))
    conversation.tutor.speech.key.get_secret_value.return_value = "dummy"
    await conversation.run("owner")
    conversation.browser.send_json.assert_awaited_once_with(
        {"type": "provider_limit", "sequence": 0}
    )
    assert conversation.refused


@pytest.mark.parametrize("refused", [True, False])
async def test_owner_and_budget_checked_and_charge_settled(conversation, monkeypatch, refused):
    c = conversation
    b = c.browser
    b.headers = {"origin": "https://useclaros.tech"}
    b.cookies = {"claros_owner": "cookie"}
    b.app.state.settings = SimpleNamespace(
        owner_cookie_name="claros_owner",
        public_origin=b.headers["origin"],
        realtime_rate_limit=10,
        realtime_rate_window_seconds=60,
    )
    b.app.state.assignment_service = SimpleNamespace(tutor=c.tutor)
    b.receive_text.return_value = BINDING.model_dump_json()
    c.tutor.speech.live = set()
    update = c.tutor.speech.budget.update

    async def run(self, owner):
        assert owner == "owner"
        assert update.call_args.kwargs["reserve"] == live.RESERVATION
        self.refused = refused
        self.seconds = None if refused else 17

    monkeypatch.setattr(live.Conversation, "run", run)
    await live.live_session(b)
    assert update.call_count == 2
    assert update.call_args.args[1] == {
        "status": "refused" if refused else "completed",
        "seconds": 0 if refused else 17,
        "charge": 0 if refused else 17 * live.PER_SECOND,
    }
    assert not c.tutor.speech.live
    assert len(json.dumps(live.configuration())) < 2048
    b.headers["origin"] = "https://other.example"
    await live.live_session(b)
    b.close.assert_awaited_with(code=1008)
    assert update.call_count == 2
