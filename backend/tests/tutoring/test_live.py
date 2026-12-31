"""The media connection carries sound and captions, never a worksheet action."""

import asyncio
import json
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import httpx
import pytest

from backend.realtime import live, rtc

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


async def test_preroll_released_on_speech_without_waiting_for_final(conversation):
    c = conversation
    await c.audio(LOUD)
    c.caption = "Yes, I hear you."
    c.browser.send_bytes.assert_not_awaited()
    await c.word(" Can you")
    c.browser.send_bytes.assert_awaited_once_with(LOUD)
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


@pytest.mark.parametrize("words", ["Hmm", "Hm.", "I see.", "I see!"])
async def test_thinking_aloud_keeps_receipt_without_tutor_hint(conversation, words):
    c = conversation
    await c.word(words[0])
    await c.audio(LOUD)
    await c.word(words[1:])
    c.caption = "Another hint"
    await c.audio(LOUD)
    await c.finish()
    await c.audio(LOUD)
    assert list(c.unclaimed) == [words]
    assert c.browser.send_json.await_args.args[0]["native"]
    assert not c.reviews and not c.pending
    assert all(call.args[0]["type"] != "caption" for call in c.browser.send_json.await_args_list)
    c.browser.send_bytes.assert_not_awaited()
    await c.activity(True)
    await c.word("What does that mean?")
    await c.audio(LOUD)
    c.browser.send_bytes.assert_awaited_once_with(LOUD)


@pytest.mark.parametrize("start,rest", [("Hmm", "?"), ("I see", " it. Why does it change?")])
async def test_thought_continues_into_question(conversation, start, rest):
    c = conversation
    await c.word(start)
    await c.audio(LOUD)
    c.browser.send_bytes.assert_not_awaited()
    await c.word(rest)
    c.browser.send_bytes.assert_awaited_once_with(LOUD)


async def test_delayed_full_stop_does_not_turn_reflection_into_a_question(conversation):
    c = conversation
    await c.word(".")
    await c.audio(LOUD)
    await c.word(" I see")
    await c.finish()
    assert list(c.unclaimed) == ["I see"]
    c.browser.send_bytes.assert_not_awaited()


@pytest.mark.parametrize("size", [13, 14, 40])
def test_live_context_protects_even_the_last_question(size):
    questions = [
        SimpleNamespace(exact_prompt=f"Explain item {n}.", instruction=f"Show reason {n}.")
        for n in range(size)
    ]
    ctx = live.task_context(questions, questions[0])
    for item in questions:
        assert item.exact_prompt in ctx and item.instruction in ctx
    questions[-1].exact_prompt = "Read " * 40 + "Name the method."
    assert "Name the method." in live.task_context(questions, questions[0])
    questions[-1].instruction = "Detail " * 900
    assert "unrelated examples only" in live.task_context(questions, questions[0])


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


async def test_academic_audio_precedes_final_and_supervision(conversation):
    c = conversation
    await c.word("Explain what use evidence means.")
    c.caption = "Wet pavement suggests recent rain."
    await c.audio(LOUD)
    c.browser.send_bytes.assert_awaited_once_with(LOUD)
    assert not c.finalized and not c.reviews
    await c.finish()
    assert c.browser.send_json.await_args.args[0]["native"]
    c.supervisor.provider = AsyncMock()
    c.supervisor.provider.complete.return_value = '{"result":"guide"}'
    c.ws = AsyncMock()
    c.schedule_review()
    c.schedule_review()
    await asyncio.gather(*c.reviews)
    assert c.supervisor.completed == c.supervisor.flags == 1
    request = c.supervisor.provider.complete.await_args.kwargs["request"]
    assert request["model"] == "gpt-6-luna" and request["service_tier"] == "fast"
    assert c.caption in request["input"] and request["store"] is False
    assert json.loads(c.ws.send.await_args.args[0])["type"] == "session.thinking.append"
    c.browser.send_bytes.assert_awaited_once()


async def test_late_word_joins_before_end_of_turn(conversation):
    c = conversation
    await c.word("I want to write it by")
    c.last_word = c.last_voice = 0
    c.speech_end = 3
    c.input_time = c.output_time = 4.9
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


@pytest.mark.parametrize("status,reason", [(401, "authorization"), (403, "access"), (429, "busy")])
async def test_declined_voice_start_releases_reservation_without_provider_text(
    conversation, monkeypatch, status, reason
):
    def reject(*args):
        rtc.check_start(httpx.Response(status, text="private error detail"))

    monkeypatch.setattr(live, "media_session", reject)
    await conversation.run("owner")
    assert conversation.refused
    conversation.browser.send_json.assert_awaited_once_with(
        {"type": "provider_rejected", "sequence": 0, "reason": reason}
    )


def test_unconfirmed_start_is_not_a_refusal():
    with pytest.raises(ValueError):
        rtc.check_start(httpx.Response(502))
    rtc.check_start(httpx.Response(201))


@pytest.mark.parametrize(
    "code",
    [
        "api_key_spend_limit_exceeded",
        "project_spend_limit_exceeded",
        "organization_spend_limit_exceeded",
        "organization_usage_limit_exceeded",
        "credit_balance_exhausted",
        "insufficient_quota",
    ],
)
def test_hard_limits_are_not_temporary_throttles(code):
    with pytest.raises(live.CreditLimit):
        rtc.check_start(httpx.Response(429, json={"error": {"code": code}}))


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
        b.send_json.assert_awaited_once_with({"type": "capture_ready", "sequence": 0})
        self.refused = refused
        self.seconds = None if refused else 17

    monkeypatch.setattr(live.Conversation, "run", run)
    await live.live_session(b)
    assert update.call_count == 2
    assert update.call_args.args[1] == {
        "status": "refused" if refused else "completed",
        "seconds": 0 if refused else 17,
        "charge": 0 if refused else 17 * live.PER_SECOND,
        **({} if refused else dict(reviews=0, flags=0, review_attempts=0, review_cost=0)),
    }
    assert not c.tutor.speech.live
    b.send_json.reset_mock()
    update.reset_mock()
    update.return_value = False
    await live.live_session(b)
    assert [call.args[0]["type"] for call in b.send_json.await_args_list] == [
        "capture_ready",
        "unavailable",
    ]
    assert update.call_count == 1
    assert len(json.dumps(live.configuration())) < 2048
    b.headers["origin"] = "https://other.example"
    await live.live_session(b)
    b.close.assert_awaited_with(code=1008)
    assert update.call_count == 1


async def test_late_supervisor_cannot_steer_a_new_turn(conversation):
    c = conversation
    c.ws = AsyncMock()
    c.supervisor.review = AsyncMock(return_value="guide")
    c.sequence = 2
    await c.supervise(1, "Why?", "Because")
    c.ws.send.assert_not_called()
    c.supervisor.review.side_effect = TimeoutError
    await c.supervise(2, "Why?", "Because")
    c.ws.send.assert_not_called()
    await c.word("Hi")
    await c.audio(LOUD)
    c.browser.send_bytes.assert_awaited_once_with(LOUD)


async def test_live_ack_is_bound_once_and_never_a_worksheet_action(conversation):
    c = conversation
    await c.word("How can I start?")
    c.caption = "Save it."
    await c.finish()
    manifest = SimpleNamespace(assignment_id="assignment", version=1)
    event = SimpleNamespace(event_id="event", question_id="question", epoch="epoch")
    assert not c.claim(manifest, event, "Save it.")
    manifest.version = 2
    assert not c.claim(manifest, event, "How can I start?")
    manifest.version = 1
    assert c.claim(manifest, event, "How can I start?")
    assert not c.claim(manifest, event, "How can I start?")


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


def test_local_models_accept_real_frame_dimensions():
    from backend.realtime.turns import Detector, probability

    d = Detector()
    assert not d.speech(bytes(1920))
    assert 0 <= probability(bytes(d.audio)) <= 1
    assert len(d.audio) == 640 * 4


def test_webrtc_uses_speech_wake_and_no_audio_format():
    c = live.configuration()
    assert c["wake_policy"] == {"type": "speech"}
    assert c["idle_timeout_s"] == 15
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


async def test_incomplete_history_waits_for_the_last_word_without_holding_sound(conversation):
    c = conversation
    await c.word("Can you")
    c.score = 0.999
    c.last_voice = live.monotonic() - 1
    c.last_word = 0
    c.output_time = 3
    task = asyncio.create_task(c.monitor())
    try:
        await c.audio(LOUD)
        c.browser.send_bytes.assert_awaited_once_with(LOUD)
        await asyncio.sleep(0.09)
        assert not c.finalized
        await c.word(" hear me?")
        c.last_word = 0
        await asyncio.sleep(0.09)
        assert c.question == "Can you hear me?"
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)


async def test_early_caption_follows_the_new_learner_turn(conversation):
    c = conversation
    c.caption = "Hi!"
    await c.word("Hello")
    calls = [call.args[0] for call in c.browser.send_json.await_args_list]
    assert [item["type"] for item in calls] == ["speech", "caption", "partial"]
    assert calls[1]["sequence"] == 1 and calls[1]["text"] == "Hi!"
    assert live.transcript("It rained.The ground is wet.") == "It rained. The ground is wet."


@pytest.mark.parametrize(
    "prefix,last",
    [("Can you show me a shorter", " example?"), ("Why does that detail count as", " evidence?")],
)
async def test_output_caption_does_not_seal_input_early(conversation, prefix, last):
    c = conversation
    await c.word(prefix)
    c.caption = "Because"
    c.last_voice = live.monotonic() - 1.3
    c.last_word = live.monotonic() - 0.9
    c.output_time = 5
    task = asyncio.create_task(c.monitor())
    try:
        await c.audio(LOUD)
        c.browser.send_bytes.assert_awaited_once_with(LOUD)
        await asyncio.sleep(0.08)
        assert not c.finalized
        await c.word(last)
        c.last_word = 0
        await asyncio.sleep(0.08)
        assert c.question == prefix + last
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)


async def test_one_second_pause_keeps_speech_and_caption_provisional(conversation):
    c = conversation
    c.input_time = 1.0
    await c.activity(True)
    await c.word("Plants need light to grow.")
    c.input_time += 1.0
    await c.audio(LOUD)
    c.caption = "What observation"
    c.last_voice = live.monotonic() - 3  # waiting on a packet is not more quiet
    await c.activity(False)
    assert not c.released
    c.browser.send_bytes.assert_not_awaited()
    await c.activity(True)
    assert not c.pending and not c.caption
    await c.word(" Is that enough evidence?")
    c.input_time += 0.6
    await c.audio(LOUD)  # late syllable of the interrupted reply
    c.browser.send_bytes.assert_not_awaited()
    await c.audio(bytes(len(LOUD)))
    c.input_time += 0.6
    await c.audio(LOUD)
    c.browser.send_bytes.assert_awaited_once_with(LOUD)
    assert c.text.endswith("grow. Is that enough evidence?")
    assert not c.finalized
    assert not any(
        e.args[0]["type"] in {"cut", "caption"} for e in c.browser.send_json.await_args_list
    )


async def test_quiet_releases_early_frames_once_without_waiting_for_more_output(conversation):
    c = conversation
    c.input_time = 1.0
    await c.activity(True)
    await c.word("Can you hear me?")
    c.input_time += 0.8
    await c.audio(LOUD)
    c.caption = "Yes!"
    c.browser.send_bytes.assert_not_awaited()
    c.input_time += 0.32
    await c.activity(False)
    await c.activity(False)
    c.browser.send_bytes.assert_awaited_once_with(LOUD)
    c.browser.send_json.assert_awaited_with({"type": "caption", "sequence": 1, "text": "Yes!"})
    assert not c.finalized


async def test_interrupt_clears_provisional_audio(conversation):
    c = conversation
    c.input_time = 1.0
    await c.activity(True)
    await c.word("Hello")
    c.input_time += 0.8
    await c.audio(LOUD)
    c.interrupt()
    c.input_time += 1.0
    await c.activity(False)
    c.browser.send_bytes.assert_not_awaited()


async def test_finished_reply_cannot_restart_in_thinking_time(conversation):
    c = conversation
    await c.word("How do I start?")
    await c.finish()
    c.caption = "What did you observe?"
    await c.audio(LOUD)
    c.last_caption = 0
    # No wall-clock timeout on a network stall or a normal sentence pause.
    for _ in range(8):
        await c.audio(bytes(len(LOUD)))
    await c.audio(LOUD)
    assert not c.blocked
    for _ in range(26):
        await c.audio(bytes(len(LOUD)))
    c.browser.send_bytes.reset_mock()
    await c.audio(LOUD)
    c.browser.send_bytes.assert_not_awaited()
    assert c.blocked
    c.reviewed = True
    c.input_time = 12
    await c.activity(True)
    await c.word("What about the diagram?")
    c.input_time += 1.2
    await c.audio(LOUD)
    c.browser.send_bytes.assert_awaited_once_with(LOUD)
    assert c.sequence == 2 and not c.caption


async def test_provider_detects_soft_opening_before_local_vad(conversation):
    c = conversation
    c.blocked = True
    c.input_time = 1
    await c.word("Can you hear me?")
    assert not c.blocked and c.quiet() == 0
    c.input_time += 1.2
    await c.audio(LOUD)
    c.browser.send_bytes.assert_awaited_once_with(LOUD)
    await c.finish()
    assert c.browser.send_json.await_args.args[0]["native"]
    c.interrupt()
    await c.word(" late text")
    assert c.blocked and not c.text
