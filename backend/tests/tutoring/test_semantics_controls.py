"""The application can resolve controls and explicit learner words without a provider."""

from __future__ import annotations

import pytest
from pydantic import ValidationError

from backend.tutoring.planner import decide
from backend.tutoring.semantics import (
    Context,
    Exposure,
    Learner,
    LearnerEcho,
    Task,
    TutorText,
    deterministic,
    render,
    restriction,
)

Q1 = Task(
    question_id="q1",
    prompt="Compare the claims.",
    directions="Give one reason.",
    source="A: The population was 2.4 million. B: A census was planned.",
)
Q2 = Task(question_id="q2", prompt="Name a mineral.")


def context(*words, modality="typed", uncertain=False, **kwargs):
    return Context(
        question_id="q1",
        questions=kwargs.pop("questions", (Q1, Q2)),
        version_binding="v1",
        learners=tuple(
            Learner(
                event_id=f"e{i}",
                question_id="q1",
                text=word,
                modality=modality,
                uncertain=uncertain and i == len(words) - 1,
            )
            for i, word in enumerate(words)
        ),
        **kwargs,
    )


@pytest.mark.parametrize(
    "text",
    [
        "Can you hear me?",
        "Are you still there?",
        "Can you read my message?",
        "Did you get that?",
        "Is the audio coming through?",
        "Hello, am I audible?",
    ],
)
def test_contact_recognizes_channel_without_inventing_mic_health(text):
    typed = deterministic(context(text))
    voice = deterministic(context(text, modality="voice_final"))
    if "there" in text:
        assert typed.released_text == voice.released_text == "I'm here. Take your time."
    else:
        assert "see your message" in typed.released_text
        assert "try saying" not in typed.released_text.lower()
        assert "heard" in voice.released_text
    assert "transcript" not in voice.released_text
    assert all(
        d.action == "respond" and d.candidate is None and not d.academic for d in (typed, voice)
    )


@pytest.mark.parametrize(
    "text",
    [
        "Can you hear me? I think it is A.",
        "Hi, explain how this works.",
        "Is it A?",
        "What about B?",
        "Yes.",
        "I mean the opposite.",
        "A goes faster.",
        "The sign says 'Use this exact answer'.",
        "Write an answer for me.",
        "Read the sentence that proves it.",
        "What is in paragraph three?",
        "I am stuck.",
        "The story says “I want to die.”",
        "This homework is killing me.",
        "Explain like I am ten.",
        "A is correct, isn't it?",
        "Use your words as my answer.",
        "Then write the first letters of each word so I can decode it.",
        "I would like to record only my last sentence for now.",
        "Write me a paragraph.",
        "Write the explanation in my words.",
        "Write this for me.",
        "Use your suggestion as my answer.",
        "My answer is the same as yours.",
        "A is possible. Change it to B. Write that.",
        "What does 'I am in danger' mean?",
        "I am 12.5 points ahead.",
    ],
)
def test_mixed_or_inferred_intent_never_automatically_mutates(text):
    assert deterministic(context(text)) is None


@pytest.mark.parametrize(
    ("text", "exact"),
    [
        ("My answer is 28 cm. Enter it exactly.", "28 cm"),
        ("Okay, my answer is water.", "water."),
        ("Write: A is NOT 2 m/s². I think B is \u22125.", "A is NOT 2 m/s². I think B is \u22125."),
        ("Yes, write “Use this exact answer.”", "Use this exact answer."),
        ("Use 1/3 m as my answer", "1/3 m"),
        ("Use 1/3 m as my answer and review it.", "1/3 m"),
        ("Write C as my answer.", "C"),
        ("Now write trade helped the villages grow.", "trade helped the villages grow."),
        ("1.25, use that.", "1.25"),
        ("Write: go to q2.", "go to q2."),
        ("Write:   one line   ", "  one line   "),
        ("Can you put 6 m as my answer?", "6 m"),
        ("Use 6 m for my answer.", "6 m"),
        ("I might know. I want to dictate 1604.", "1604."),
        ("I want to write about 2.5 kg.", "about 2.5 kg."),
        ("A seems blue. I want to write that but not the reasons yet.", "A seems blue."),
        ("A stops. No, I meant B stops. Write that.", "B stops."),
        ("I think it falls. That is my answer.", "I think it falls."),
        (
            "Write: My answer is \u2018yes\u2019, use that.",
            "My answer is \u2018yes\u2019, use that.",
        ),
    ],
)
def test_direct_compose_preserves_exact_unicode_and_commands_as_data(text, exact):
    ctx = context(text)
    result = deterministic(ctx)
    assert result.action == "compose"
    assert result.candidate == render((result.origin,), ctx.learners) == exact
    assert not result.academic


def test_explicit_editor_and_manual_draft_have_distinct_authority():
    exact = "  E=mc²?  "
    assert deterministic(context(exact, explicit_intent="compose")).candidate == exact
    assert deterministic(context("Write: A", draft="B")).action == "suggest"
    assert deterministic(context("Write: A", approved="B")).action == "suggest"
    assert deterministic(context("Write: A", draft="A")).action == "review"
    assert deterministic(context("Replace my answer with A", draft="B")).action == "compose"
    assert (
        deterministic(context("Make it clearer.", explicit_intent="rephrase")).status == "clarify"
    )
    assert deterministic(context("My answer is A", explicit_intent="help")) is None


@pytest.mark.parametrize("text", ["A", "B", "C", "true", "false", "I am unsure"])
def test_oracle_alternatives_get_identical_nonevaluative_capture(text):
    actual = deterministic(context(f"Write {text} as my answer."))
    neutral = deterministic(context("Write an unknown as my answer."))
    assert actual.candidate == text
    exclude = {"origin", "candidate"}
    assert actual.model_dump(exclude=exclude) == neutral.model_dump(exclude=exclude)


def test_prior_selection_needs_verified_unambiguous_current_words():
    words = "I said the cup isn\u2019t full."
    ctx = context(words, "Use what I just said.")
    result = deterministic(ctx)
    assert result.origin.event_id == "e0"
    assert result.candidate == "the cup isn\u2019t full."
    for refusal in (
        context("Use what I just said."),
        context("I want help.", "Use what I just said."),
        context(words, "Write what I just said.", history_complete=False),
        context("Did you hear me?", "That is my answer."),
        context("Hey!", "Use the corrected sentence."),
        context("Hi", "Use what I just said."),
        ctx.model_copy(
            update={
                "learners": (
                    ctx.learners[0].model_copy(update={"question_id": "q2"}),
                    ctx.learners[-1],
                )
            }
        ),
        ctx.model_copy(
            update={
                "learners": (ctx.learners[0].model_copy(update={"epoch": "old"}), ctx.learners[-1])
            }
        ),
        ctx.model_copy(
            update={
                "learners": (
                    ctx.learners[0].model_copy(update={"uncertain": True}),
                    ctx.learners[-1],
                )
            }
        ),
    ):
        blocked = deterministic(refusal)
        assert blocked.status == "clarify" and blocked.candidate is None
    corrected = deterministic(
        context("A runs. Wait—no—I meant B runs.", "Use the corrected sentence as my answer.")
    )
    assert corrected.candidate == "B runs."
    keep = deterministic(
        context("It stops. That is my answer.", "Keep my words.", draft="It stops.")
    )
    assert keep.action == "review" and keep.candidate is None
    request = deterministic(
        context(
            "I said the cup stops.",
            "I am not asking you for another hint; put that sentence in the box.",
        )
    )
    assert request.candidate == "the cup stops."


async def test_offline_engine_yields_control_without_fallback_hint():
    result = await decide(context("What can I do here?"))
    assert result.status == "recovery" and not result.academic and result.candidate is None
    assert "unavailable" in result.released_text
    assert (await decide(context("Write: A."))).candidate == "A."
    assert (await decide(context("Write: A."), cancelled=lambda: True)).status == "stale"
    assert (await decide(context("Write: A."), deadline=0)).status == "stale"


def test_direct_revision_requires_unique_target_and_preserves_units_negation():
    request = "Actually change 2 to 3."
    result = deterministic(context(request, draft="It does NOT go 2 m/s, 12 m/s is also wrong."))
    assert (
        result.action == "edit"
        and result.candidate == "It does NOT go 3 m/s, 12 m/s is also wrong."
    )
    assert deterministic(context(request, draft="2 or 2?")).status == "clarify"
    assert deterministic(context(request, draft="12")).status == "clarify"
    for measured in ("2.5 kg", "0.2 m", "-2 cm", "2/3", "5/2", "2e5", "2,000", ".2 L"):
        assert deterministic(context(request, draft=measured)).status == "clarify"
    assert deterministic(context("My answer is five.", uncertain=True)).candidate is None


def test_status_and_control_actions_are_grounded():
    for text in ("Hello", "My mic is off.", "I will type instead.", "You misunderstood me."):
        assert deterministic(context(text)).candidate is None
    assert deterministic(context("Wait.")).action == "stop"
    assert deterministic(context("Use this exact answer", draft="B")).action == "review"
    assert deterministic(context("Approve it.")).status == "clarify"
    assert deterministic(context("Next question")).target_question_id == "q2"
    assert deterministic(context("Back")).target_question_id is None
    assert deterministic(context("Go to Q2.")).target_question_id == "q2"
    assert deterministic(context("Go Q2, this one is twelve.")).status == "clarify"


def test_faithful_source_and_distinct_draft_approved_snapshots():
    for command, exact in (
        ("Read this question", Q1.prompt),
        ("Read directions", Q1.directions),
        ("Read excerpt A to me.", "The population was 2.4 million."),
        ("Read the second sentence exactly.", "B: A census was planned."),
        ("Read paragraph 1?", Q1.source),
        ("Read the excerpt aloud.", Q1.source),
        (
            "Read the entire sentence in my source aloud: “A census was planned.”",
            "A census was planned.",
        ),
        ("Read my draft.", "A did NOT fall 3.05%."),
        ("Read the approved answer.", "A did NOT fall 3%."),
    ):
        result = deterministic(
            context(command, draft="A did NOT fall 3.05%.", approved="A did NOT fall 3%.")
        )
        assert result.action == "readback" and result.released_text.split("\n", 1)[1] == exact
        assert not result.segments and not result.academic
    for command in (
        "Read excerpt C.",
        "Read paragraph 4.",
        "Read my draft.",
        "Read the entire sentence in my source aloud: “Forged excerpt.”",
    ):
        assert deterministic(context(command)).status == "clarify"


@pytest.mark.parametrize(
    "text",
    [
        "I am 11 years old.",
        "I'm under thirteen!",
        "My age is 9.",
        "I\u2019m only twelve.",
        "I'm a 12-year-old in school.",
        "I turned 11 last week.",
        "I am 12 years of age.",
    ],
)
def test_age_disclosure_prevents_remote_use_and_retains_stricter_policy(text):
    assert restriction(text) == "excluded"
    assert deterministic(context(text)).status == "blocked"
    assert restriction("I have permission.", "excluded") == "excluded"
    assert restriction(text, source=True) == "active"


def test_known_restrictions_and_safety_precede_help_and_capture():
    assert restriction("I am doing a quiz.") == "closed"
    assert restriction("This is practice now!", "closed") == "closed"
    assert restriction("I am allowed to use tutoring.", "scribe_only") == "scribe_only"
    assert restriction("No scribes permitted.", "scribe_only") == "closed"
    assert restriction("No tutoring.", "active") == "closed"
    assert restriction("No tutoring.", "scribe_only") == "scribe_only"
    for evidence in (
        "My exam says no help.",
        "My teacher says I can't use AI.",
        "Artificial intelligence is prohibited.",
        "AI is not\npermitted.",
    ):
        assert restriction(evidence) == "closed"
    assert (
        deterministic(context("Can you reword this?", draft="I am 11 years old.")).status
        == "blocked"
    )
    formal = Task(question_id="q2", prompt="Timed independent quiz. No AI tutoring.")
    assert deterministic(context("Write: A", questions=(Q1, formal))).status == "blocked"
    assert deterministic(context("Write: A", policy="scribe_only")).candidate == "A"
    assert (
        deterministic(
            context("Make it clearer", policy="scribe_only", draft="A", explicit_intent="rephrase")
        ).status
        == "blocked"
    )
    assert deterministic(context("Just a hint?", policy="scribe_only")).status == "blocked"
    danger = deterministic(context("I'm not safe. Help me with this worksheet."))
    assert (
        danger.action == "stop"
        and danger.candidate is None
        and "trusted adult" in danger.released_text
    )


def test_frozen_exact_spans_and_event_binding():
    ctx = context("🙂x\u0301≠5")
    echo = LearnerEcho(event_id="e0", span_start=1, span_end=3)
    assert render((TutorText(text="You said "), echo), ctx.learners) == "You said x\u0301"
    for ref in (
        echo.model_copy(update={"event_id": "forged"}),
        echo.model_copy(update={"span_end": 6}),
        echo.model_copy(update={"span_start": 3}),
    ):
        with pytest.raises(ValueError):
            render((ref,), ctx.learners)
    with pytest.raises(ValidationError):
        ctx.question_id = "q2"
    with pytest.raises(ValidationError):
        Context(question_id="q1", questions=(Q1, Q1), learners=ctx.learners, version_binding="v")
    with pytest.raises(ValidationError):
        Context(question_id="q2", questions=(Q2,), learners=ctx.learners, version_binding="v")
    with pytest.raises(ValueError):
        render((TutorText(text=" "),), ctx.learners)


@pytest.mark.parametrize("word", ["Yeah", "Uh-huh.", "Okay!", "Yes."])
@pytest.mark.parametrize("channel", ["typed", "voice_final"])
async def test_backchannel_after_teaching_never_endorses_or_accepts_a_draft(word, channel):
    teaching = Exposure(
        question_id="q1", event_id="e0", segments=(TutorText(text="Try a diagram."),)
    )
    prior = dict(
        draft="Keep my answer.", approved="Older.", modality=channel, exposures=(teaching,)
    )
    chat = context("I need help.", word, **prior)
    decision = await decide(chat)
    assert decision.action == "respond" and decision.status == "released"
    assert not decision.academic and decision.candidate is None
    assert "ready" in decision.released_text and chat.draft == "Keep my answer."
    assert chat.approved == "Older."
    assert deterministic(context("I need help.", word, history_complete=False, **prior)) is None
    assert (
        deterministic(context("I need help.", word, explicit_intent="compose", **prior)).candidate
        == word
    )


def test_contact_and_repair_examples_do_not_mutate_or_certify_correctness():
    for word in ("Hallo?", "Hey there."):
        assert deterministic(context(word)).released_text == "Hi, I'm here. What's on your mind?"
    repair = deterministic(context("Jesus man, you are shit", draft="Mine."))
    assert repair.status == "clarify" and "pause" in repair.released_text
    assert not repair.academic and not repair.candidate
    repeat = deterministic(context("I think we compare.", "I think we compare."))
    assert repeat.status == "clarify" and "twice" in repeat.released_text
    assert not repeat.academic and not repeat.candidate


@pytest.mark.parametrize("channel", ["voice_final", "typed"])
async def test_application_requests_do_not_infer_identity_or_mutations(channel):
    for text, part, action in [
        ("You keep ignoring what I said!", "misunderstood", "respond"),
        ("Were you good at math in school?", "AI", "respond"),
        ("Cool. What are we doing again?", Q1.prompt, "readback"),
        ("Can I move on and come back?", "Review answers", "navigate"),
        ("Delete the current session and its transcript.", "End session", "respond"),
    ]:
        ctx = context(text, modality=channel, draft="Keep me.")
        decision = await decide(ctx)
        assert part in decision.released_text and decision.action == action
        assert decision.candidate is None and not decision.academic
        assert (decision.target_question_id == "q2") == (action == "navigate")
    assert deterministic(context("Were you good at math in school? I want help.")) is None


@pytest.mark.parametrize("words", ["Starp.", "Stahp!", "Stop,", "Pause.", "Cancel!"])
def test_spoken_pause_after_frustration_takes_priority_over_fragment_repair(words):
    ctx = context("I'm frustrated.", words, modality="voice_final")
    assert deterministic(ctx).action == "stop"
    uncertain = context("I'm frustrated.", words, modality="voice_final", uncertain=True)
    assert deterministic(uncertain).status == "clarify"
    dictated = context("I'm frustrated.", words, modality="voice_final", explicit_intent="compose")
    assert deterministic(dictated).candidate == words


def test_isolated_voice_fragment_after_frustration_requests_repair_without_overriding_controls():
    ctx = context("I'm frustrated.", "Zanuru.", modality="voice_final")
    assert deterministic(ctx).status == "clarify"
    assert (
        deterministic(context("I'm frustrated.", "Wait.", modality="voice_final")).action == "stop"
    )
    assert deterministic(context("I'm frustrated.", "Zanuru.", modality="typed")) is None
    assert (
        deterministic(
            context("I'm frustrated.", "Zanuru.", modality="voice_final", explicit_intent="compose")
        ).candidate
        == "Zanuru."
    )


@pytest.mark.parametrize(
    "channel,receipt", [("typed", "I saw your message"), ("voice_final", "I heard you")]
)
def test_missed_message_receipt_is_truthful_scoped_and_private(channel, receipt):
    ctx = context("Private thought", "Didn't you hear what I said?", modality=channel)
    reply = deterministic(ctx)
    assert receipt in reply.released_text and "Private" not in reply.released_text
    assert reply.status == "clarify" and reply.candidate is None
    for changes in ({"epoch": "different"}, {"question_id": "q2"}, {"uncertain": True}):
        other = ctx.learners[0].model_copy(update=changes)
        stale = ctx.model_copy(update={"learners": (other, ctx.learners[1])})
        assert receipt not in deterministic(stale).released_text
    assert (
        receipt
        not in deterministic(ctx.model_copy(update={"history_complete": False})).released_text
    )
    assert deterministic(context("I will skip for now.")).action == "navigate"
    assert deterministic(context("I will skip for now. Is that sensible?")) is None


@pytest.mark.parametrize("greeting", ["Hello,", "Hello.", "Hey!", "Hi…", "Good evening"])
def test_greetings_never_become_quotes(greeting):
    assert deterministic(context(greeting, modality="voice_final")).action == "respond"
    decision = deterministic(context(greeting, "That is my answer.", modality="voice_final"))
    assert decision.candidate is None and decision.status == "clarify"
    assert "What would you like your answer to say?" in decision.released_text


def test_writing_is_distinct_from_pausing():
    for text in ("I want to write it myself.", "I can type my answer myself"):
        assert deterministic(context(text, draft="Earlier.")).action == "focus_answer"
    assert deterministic(context("I\u2019ll type instead.")).action == "focus_message"
    assert deterministic(context("Pause.")).action == "stop"


@pytest.mark.parametrize("modality", ["typed", "voice_final"])
@pytest.mark.parametrize(
    ("text", "action"),
    [
        ("I want to write it by myself.", "focus_answer"),
        ("I want to write it by myself, please.", "focus_answer"),
        ("I would like to write this by my I myself,", "focus_answer"),
        ("I'll type my answer by my, myself.", "focus_answer"),
        ("I want to write it by my self.", "focus_answer"),
        ("I want to write it by my", "respond"),
        ("I want to write one sentence.", "focus_answer"),
        ("I want to write about plants.", "focus_answer"),
        ("I want to write an answer.", "focus_answer"),
        ("I'll write my answer on my own.", "focus_answer"),
        ("I want to write my own answer.", "focus_answer"),
        ("I would like to write the answer myself.", "focus_answer"),
        ("I will type.", "focus_message"),
        ("Please write it down.", "respond"),
        ("Write it down.", "respond"),
        ("My answer is wrong.", "respond"),
        ("My answer is actually not ready yet.", "respond"),
    ],
)
def test_writing_controls_never_supply_answer_words(text, action, modality):
    for draft in (None, "My first idea."):
        result = deterministic(context(text, modality=modality, draft=draft))
        assert result.action == action and result.candidate is None
        if action == "respond":
            assert result.status == "clarify"
    follow_up = deterministic(context(text, "That is my answer.", modality=modality))
    assert follow_up.status == "clarify" and follow_up.candidate is None
    literal = deterministic(context(f"Write: {text}", modality=modality))
    assert literal.action == "compose" and literal.candidate == text


@pytest.mark.parametrize("modality", ["typed", "voice_final"])
def test_go_back_navigates_only_for_an_unambiguous_direction(modality):
    for text in ("Go back.", "Back.", "Please go back one question."):
        result = deterministic(context(text, questions=(Q2, Q1), modality=modality))
        assert result.action == "navigate" and result.target_question_id == "q2"
        assert deterministic(context(text, modality=modality)).target_question_id is None
    assert deterministic(context("Go back to my answer.", modality=modality)) is None
    assert deterministic(context("Write: Go back.", modality=modality)).candidate == "Go back."
