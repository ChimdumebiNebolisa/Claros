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
    monkeypatch.setattr(live, "media_session", Mock(side_effect=live.CreditLimit))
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
    c.tutor.speech.sessions = {}
    c.tutor._load.return_value.manifest.questions = [
        SimpleNamespace(question_id="question", exact_prompt="Why?", instruction=None)
    ]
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


async def test_contact_does_not_allow_worksheet_speech(conversation):
    await conversation.word("Hello")
    conversation.caption = "Save the answer"
    await conversation.audio(LOUD)
    await conversation.finish()
    conversation.browser.send_bytes.assert_not_awaited()
    assert not conversation.browser.send_json.await_args.args[0]["native"]


async def test_live_proposal_is_bound_once_and_never_a_worksheet_action(conversation):
    c = conversation
    await c.word("How can I start?")
    c.reply.append("Compare both cases.")
    await c.audio(LOUD)
    await c.finish()
    manifest = SimpleNamespace(assignment_id="assignment", version=1)
    event = SimpleNamespace(event_id="event", question_id="question", epoch="epoch")
    assert c.claim(manifest, event, "Something else") is None
    manifest.version = 2
    assert c.claim(manifest, event, "How can I start?") is None
    manifest.version = 1
    reply = c.claim(manifest, event, "How can I start?")
    assert reply is c.reply
    assert c.claim(manifest, event, "How can I start?") is None
    assert await reply.proposal() == "Compare both cases."
    reply.last_sound -= 1
    assert not reply.audio(reply.text)
    c.browser.send_bytes.assert_not_awaited()
    reply.approved = True
    assert not reply.audio("Different text")
    assert reply.audio(reply.text) == LOUD
    reply.append(" Extra content.")
    assert not reply.audio("Compare both cases.")
    assert not reply.frames


async def test_interrupt_wakes_pending_live_assessment(conversation):
    reply = conversation.reply
    reply.append("Wait")
    reply.record(LOUD)
    conversation.interrupt()
    assert await reply.proposal() is None
    assert reply.invalid and not reply.frames


@pytest.mark.parametrize("split", [False, True])
async def test_multi_sentence_review_is_independent_of_delta_boundaries(split):
    reply = live.LiveReply()
    parts = ["Start with the diagram.", " What changes?"]
    for chunk in parts if split else ["".join(parts)]:
        reply.append(chunk)
    assert await reply.proposal() == "".join(parts)
    reply.approved = True
    reply.append(" Late words.")
    assert reply.invalid and not reply.audio("".join(parts))


async def test_rtc_capture_has_one_clock_and_flushes_on_pause():
    from backend.realtime.rtc import Microphone

    mic = Microphone()
    await mic.push(bytes(1920))
    frames = [await mic.recv(), await mic.recv()]
    assert [frame.pts for frame in frames] == [0, 480]
    assert frames[1].sample_rate == 24000
    await mic.push(bytes(1920))
    mic.clear()
    assert mic.queue.empty()


async def test_unpunctuated_stable_proposal_requires_a_quiet_audio_tail():
    reply = live.LiveReply()
    reply.append("Try comparing the two pictures")
    reply.record(LOUD)
    reply.changed -= 1
    reply.last_sound -= 1
    assert await reply.proposal() == reply.text
    assert not reply.audio(reply.text)
    reply.approved = True
    assert reply.audio(reply.text) == LOUD


def test_local_models_accept_real_frame_dimensions():
    from backend.realtime.turns import Detector, probability

    d = Detector()
    assert not d.speech(bytes(1920))
    assert 0 <= probability(bytes(d.audio)) <= 1
    assert len(d.audio) == 640 * 4


def test_webrtc_uses_speech_wake_and_no_audio_format():
    c = live.configuration()
    assert c["wake_policy"] == {"type": "speech"}
    assert c["idle_timeout_s"] == 8
    assert "format" not in c["audio"]
    assert c["store"] is False
    assert "six words" not in c["instructions"]


async def test_pause_after_because_does_not_finalize_a_high_score(conversation):
    c = conversation
    await c.word("Maybe because...")
    c.score = 0.999
    c.last_voice = live.monotonic() - 1
    c.last_word = 0
    c.output_time = 4
    task = asyncio.create_task(c.monitor())
    try:
        await asyncio.sleep(0.08)
        assert not c.finalized
        await c.word(" I saw it change.")
        c.last_word = 0
        await asyncio.sleep(0.08)
        assert c.finalized
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
