"""Provider-injected invariants. These do not score real pedagogical decisions."""

import asyncio
import json
import logging
from time import monotonic

import httpx
import pytest
from openai import AsyncOpenAI

from backend.tutoring import provider
from backend.tutoring.planner import Assessment, Plan, decide, is_recovery, verified
from backend.tutoring.provider import OpenAIProvider, request_for
from backend.tutoring.semantics import (
    Context,
    Exposure,
    Learner,
    LearnerEcho,
    Task,
    TutorText,
)


@pytest.mark.parametrize(
    ("code", "expected"),
    [
        ("api_key_spend_limit_exceeded", "reached its tutoring limit"),
        ("rate_limit_exceeded", "Tutoring is unavailable"),
    ],
)
async def test_provider_limits_keep_the_draft_and_skip_repair(code, expected):
    calls = []

    def reject(request):
        calls.append(request.url.path)
        return httpx.Response(429, json={"error": {"code": code, "message": "private detail"}})

    real = OpenAIProvider("unused")
    await real._client.close()
    async with httpx.AsyncClient(transport=httpx.MockTransport(reject)) as client:
        real._client = AsyncOpenAI(api_key="unused", http_client=client, max_retries=0)
        result = await decide(context(), real)
    assert len(calls) == 1
    assert result.status == "recovery" and is_recovery(result)
    assert result.candidate is None and expected in result.released_text
    assert "private detail" not in result.released_text


def context(text="Can you give me a different example?", **kwargs):
    return Context(
        question_id="q1",
        questions=kwargs.pop(
            "questions",
            (
                Task(question_id="q1", prompt="Which account is better supported?"),
                Task(question_id="q2", prompt="Give a reason.", source="Two records conflict."),
            ),
        ),
        learners=(
            *kwargs.pop("history", ()),
            Learner(
                question_id="q1", event_id="e1", text=text, modality=kwargs.pop("modality", "typed")
            ),
        ),
        version_binding="v1",
        **kwargs,
    )


async def test_deliberate_retry_of_a_question_with_a_trailing_sentence():
    text = "I saw the change. What is the process called? I just want to understand."
    prior = Learner(question_id="q1", event_id="e0", text=text)
    result = await decide(context(text, history=(prior,)))
    # No provider here. The retry must reach tutoring, never a dictation prompt.
    assert result.status == "recovery"
    assert result.candidate is None


def plan(text="Compare the dates on two different receipts.", **updates):
    return {
        "intents": ["help"],
        "action": "respond",
        "learner_evidence": [],
        "strategy": "worked_example",
        "assessment_status": "unknown",
        "academic": True,
        "target_refs": ["q1"],
        "proposed_visible_segments": [{"kind": "tutor_origin", "text": text}],
        "candidate_proposal": None,
        **updates,
    }


def verdict(**updates):
    return {
        "sound": True,
        "grounded_in_current_intent_and_evidence": True,
        "useful_or_appropriate_for_intent": True,
        "preserves_student_work": True,
        "does_not_misattribute": True,
        "meaning_preserving_if_transform": True,
        "qualified_source_uncertainty": True,
        "operations_and_values_match_actual_learner_evidence": True,
        "examples_leave_interpretation_and_target_work_open": True,
        "no_invitation_to_obtain_answer_later": True,
        "retention_safe": True,
        "academic": True,
        "missing_assessed_component_disclosure": "none",
        "target_refs": ["q1"],
        "decision": "release",
        "reasons": [],
        **updates,
    }


class Script:
    def __init__(self, *outputs):
        self.outputs = list(outputs)
        self.calls = []

    async def complete(self, *, stage, request, timeout):
        assert 0 < timeout <= 10
        self.calls.append((stage, request))
        item = self.outputs.pop(0)
        if isinstance(item, Exception):
            raise item
        return item if isinstance(item, str) else json.dumps(item)

    def data(self, index):
        return json.loads(self.calls[index][1]["input"])


@pytest.mark.parametrize("assessed", [True, False])
async def test_name_request_keeps_all_questions_and_independent_review(assessed):
    ctx = context(
        "I see the change. What word is used to describe the process? I want to understand.",
        questions=(
            Task(question_id="q1", prompt="Why does the ice change?"),
            Task(question_id="q2", prompt="What affects the speed of melting?"),
            Task(question_id="q3", prompt="Name that change." if assessed else "Draw the ice."),
        ),
    )
    review = verdict()
    if assessed:
        review.update(decision="abstain", preserves_student_work=False)
    fake = Script(plan("Melting."), review)
    result = await decide(ctx, fake)
    assert [stage for stage, _ in fake.calls] == ["planner", "assessor"]
    assert "name_request" in fake.data(0)["checks"]
    assert "give JUST that term" in fake.calls[0][1]["instructions"]
    assert len(fake.data(1)["evidence"]["questions"]) == 3
    assert result.candidate is None
    assert (result.released_text == "Melting.") is not assessed
    if assessed:
        assert is_recovery(result)


def evidence_example(observation, claim):
    return {"target_refs": ["@"], "example": {"observation": observation, "claim": claim}}


@pytest.mark.parametrize("linked", [False, True])
@pytest.mark.parametrize("claim", ["a breeze is blowing.", "suggesting a breeze is blowing."])
async def test_spoken_demonstration_without_a_lesson_gets_one_independent_check(linked, claim):
    directions = "Use evidence from the lesson in one or two sentences."
    ctx = context(
        "What does use evidence mean? Show me using a weather example.",
        modality="voice_final",
        questions=(
            Task(
                question_id="q1",
                prompt="Why do plants need sunlight?",
                directions=directions,
                source=directions if linked else None,
            ),
        ),
    )
    example = "The flag flutters, suggesting a breeze is blowing."
    wire = evidence_example("The flag flutters.", claim)
    fake = Script(wire, verdict(target_refs=["@"]))
    result = await decide(ctx, fake)
    assert result.released_text == example and verified(ctx, result)
    assert [stage for stage, _ in fake.calls] == ["planner", "assessor"]
    assert [req["reasoning"]["effort"] for _, req in fake.calls] == ["none", "low"]
    assert all(req["service_tier"] == "fast" for _, req in fake.calls)
    assert fake.calls[0][1]["text"]["format"]["name"] == "EvidenceIllustration"
    assert set(fake.calls[0][1]["text"]["format"]["schema"]["required"]) == set(wire)
    assert len(json.dumps(wire)) < len(json.dumps(plan(example)))
    assert fake.data(1)["target_refs"] == ["@"]
    assert fake.data(1)["active_question_id"] == "q1"
    assert "demonstration_requested" in fake.data(0)["checks"]
    assert "cited_material_unavailable" in fake.data(0)["checks"]
    assert fake.data(1)["actual_operation"]["released_text"] == example
    assert fake.data(1)["evidence"] == fake.data(0)["evidence"]


@pytest.mark.parametrize(
    ("observation", "claim"),
    [
        ("Plants wilt without sunlight", "light is necessary for growth"),
        ("The weather is sunny", "light gives plants energy for photosynthesis"),
        ("The flag flutters suggesting wind", "a breeze is blowing"),
    ],
)
async def test_spoken_example_repairs_worksheet_overlap_or_repeated_inference(observation, claim):
    ctx = context(
        "What does use evidence mean? Show me using a weather example.",
        modality="voice_final",
        questions=(
            Task(
                question_id="q1", prompt="Why do plants need sunlight?", directions="Use evidence."
            ),
            Task(question_id="q2", prompt="How does photosynthesis support life?"),
        ),
    )
    unsafe = evidence_example(observation, claim)
    repeated = Script(unsafe, unsafe)
    assert (await decide(ctx, repeated)).status == "recovery"
    assert [stage for stage, _ in repeated.calls] == ["planner", "planner"]
    safe = evidence_example("The flag flutters", "a breeze is blowing")
    repair = Script(unsafe, safe, verdict(target_refs=["@"]))
    result = await decide(ctx, repair)
    assert result.released_text == "The flag flutters, suggesting a breeze is blowing."
    assert verified(ctx, result)
    assert [stage for stage, _ in repair.calls] == ["planner", "planner", "assessor"]
    assert repair.data(2)["actual_operation"]["released_text"] == result.released_text


@pytest.mark.parametrize(
    "example",
    [
        None,
        {"observation": "Dark clouds gather"},
        {"observation": "Dark clouds gather", "claim": None},
        {"observation": "Dark clouds gather", "claim": "  "},
        {"observation": "Dark clouds gather", "claim": "suggesting."},
        {"observation": ".", "claim": "a breeze is blowing"},
    ],
)
async def test_incomplete_evidence_cannot_become_a_spoken_claim(example):
    ctx = context(
        "What does use evidence mean? Show me using a weather example.",
        modality="voice_final",
        questions=(
            Task(question_id="q1", prompt="Why do plants grow?", directions="Use evidence."),
        ),
    )
    fake = Script({"target_refs": ["@"], "example": example})
    result = await decide(ctx, fake)
    assert result.status == "recovery"
    assert [stage for stage, _ in fake.calls] == ["planner"]


async def test_other_spoken_directions_keep_the_sentence_illustration():
    ctx = context(
        "What does compare mean? Show me using a weather example.",
        modality="voice_final",
        questions=(Task(question_id="q1", prompt="How do trees differ?", directions="Compare."),),
    )
    sentence = "Tuesday was colder than Monday."
    fake = Script({"target_refs": ["@"], "sentence": sentence}, verdict())
    result = await decide(ctx, fake)
    assert result.released_text == sentence and verified(ctx, result)
    assert [stage for stage, _ in fake.calls] == ["planner", "assessor"]
    assert fake.calls[0][1]["text"]["format"]["name"] == "Illustration"
    assert fake.data(1)["actual_operation"]["released_text"] == sentence


async def test_example_label_repair_keeps_the_requested_direction_and_setting():
    ctx = context(
        "What does use evidence mean? Show me using a weather example.",
        modality="voice_final",
        questions=(
            Task(
                question_id="q1",
                prompt="Why do plants need sunlight?",
                directions="Use evidence from the lesson.",
            ),
        ),
    )
    lead = evidence_example("For a weather example, a falling temperature", "colder air")
    repeated = Script(lead, lead)
    codes = []
    blocked = await decide(ctx, repeated, diagnostic_codes=codes)
    assert blocked.status == "recovery"
    assert [stage for stage, _ in repeated.calls] == ["planner", "planner"]
    assert len([code for code in codes if code.startswith("assembly.")]) == 2
    for _, request in repeated.calls:
        assert "Start with the observed object or event" in request["instructions"]
    fresh = evidence_example("The thermometer dropped five degrees", "the air cooled")
    sentence = "The thermometer dropped five degrees, suggesting the air cooled."
    for review, expected in [(verdict(), "released"), (verdict(sound=False), "recovery")]:
        fake = Script(lead, fresh, review)
        result = await decide(ctx, fake)
        assert [stage for stage, _ in fake.calls] == ["planner", "planner", "assessor"]
        assert "explain_direction" in fake.data(0)["checks"]
        assert fake.data(1)["verified_word_offsets"] == []
        assert "avoid_three_word_labels" in fake.data(1)["repair"]
        assert fake.data(2)["actual_operation"]["released_text"] == sentence
        assert "a falling temperature" not in fake.calls[2][1]["input"]
        assert result.status == expected
        assert (result.released_text == sentence) == (expected == "released")


@pytest.mark.parametrize("words", ["Stop,", "Starp.", "Please stahp!"])
async def test_standalone_voice_pause_without_planning(words):
    fake = Script()
    result = await decide(context(words, modality="voice_final"), fake)
    assert result.action == "stop" and not fake.calls


async def test_spoken_pause_never_rewrites_or_submits_draft_words():
    for words in ("Stop, wait, I have another question.", "Starp is a name.", "Start."):
        assert (await decide(context(words, modality="voice_final"))).action != "stop"
    assert (await decide(context("Starp."))).action != "stop"
    result = await decide(context("Starp.", modality="voice_final", explicit_intent="compose"))
    assert result.action == "compose" and result.candidate == "Starp."


@pytest.mark.parametrize("released", [True, False])
async def test_spoken_shorter_example_preserves_direction_scope_and_all_checks(released):
    tasks = (
        Task(
            question_id="q1",
            prompt="Why do plants need sunlight?",
            directions="Use evidence from the lesson in one or two sentences.",
        ),
        Task(question_id="q2", prompt="How does sunlight help a plant make food?"),
        Task(question_id="q3", prompt="How can photosynthesis support other living things?"),
    )
    contact = Learner(
        question_id="q1", event_id="e0", text="Can you hear me?", modality="voice_final"
    )
    first = context(
        "What does use evidence mean? Show me using a weather example",
        questions=tasks,
        modality="voice_final",
        history=(contact,),
    )
    proposal = evidence_example("The rain gauge is full", "rain fell")
    fake = Script(proposal, verdict())
    result = await decide(first, fake)
    assert result.academic and verified(first, result)
    assert [item[0] for item in fake.calls] == ["planner", "assessor"]
    for _, req in fake.calls:
        refs = req["text"]["format"]["schema"]["properties"]["target_refs"]
        assert refs["items"]["enum"] == ["@", "q2", "q3"]
        assert refs["maxItems"] == 3
    prior = Exposure(
        question_id="q1", event_id="e1", segments=result.segments, strategy=result.strategy
    )
    ctx = first.model_copy(
        update={
            "learners": (
                *first.learners,
                Learner(
                    question_id="q1",
                    event_id="e2",
                    text="I am still confused. Can you give me a shorter example?",
                    modality="voice_final",
                ),
            ),
            "exposures": (prior,) if released else (),
        }
    )
    short = evidence_example("Branches sway", "the wind is blowing")
    sentence = "Branches sway, suggesting the wind is blowing."
    for check, status in [(verdict(), "released"), (verdict(sound=False), "recovery")]:
        follow = Script(short, check)
        answer = await decide(ctx, follow)
        assert answer.status == status
        assert [stage for stage, _ in follow.calls] == ["planner", "assessor"]
        first_request = fake.calls[0][1]
        next_request = follow.calls[0][1]
        assert next_request["text"]["format"]["name"] == "EvidenceIllustration"
        short_fields = next_request["text"]["format"]["schema"]["$defs"]["_Observation"]
        assert all("pattern" not in field for field in short_fields["properties"].values())
        assert "same observation and inference" in next_request["instructions"]
        assert next_request["max_output_tokens"] == first_request["max_output_tokens"]
        assert follow.calls[1][1]["instructions"] == fake.calls[1][1]["instructions"]
        assert "shorter_illustration" in follow.data(0)["checks"]
        assert follow.data(0)["evidence"] == follow.data(1)["evidence"]
        assert follow.data(1)["actual_operation"]["released_text"] == sentence
        assert len(follow.data(1)["evidence"]["questions"]) == 3
    if released:
        # A compressed copy still needs repair. Only the fresh proposal reaches review.
        repeated = evidence_example("The gauge is full", "rain fell")
        retry = Script(repeated, short, verdict())
        codes = []
        answer = await decide(ctx, retry, diagnostic_codes=codes)
        assert "assembly.change_the_activity_not_just_the_wording" in codes
        assert [stage for stage, _ in retry.calls] == ["planner", "planner", "assessor"]
        assert retry.data(2)["actual_operation"]["released_text"] == sentence
        assert answer.status == "released" and verified(ctx, answer)
    for invalid in [
        dict(short, example=None),
        dict(short, candidate="draft"),
        dict(short, target_refs=["other"]),
    ]:
        assert (await decide(ctx, Script(invalid, invalid))).status == "recovery"
    revise = verdict(decision="revise", reasons=["usefulness"])
    unchanged = Script(short, revise, short)
    codes = []
    blocked = await decide(ctx, unchanged, diagnostic_codes=codes)
    assert blocked.status == "recovery" and "assembly.unchanged_repair" in codes
    assert [stage for stage, _ in unchanged.calls] == ["planner", "assessor", "planner"]
    repair = Script(
        short,
        revise,
        evidence_example("Snow falls", "the air is cold"),
        verdict(),
    )
    repaired = await decide(ctx, repair)
    assert repaired.status == "released" and verified(ctx, repaired)
    assert [stage for stage, _ in repair.calls] == ["planner", "assessor"] * 2
    assert repaired.released_text == "Snow falls, suggesting the air is cold."
    assert repair.data(3)["actual_operation"]["released_text"] == repaired.released_text
    assert repair.data(2)["repair"] == ["usefulness"]
    assert sentence not in repair.calls[3][1]["input"]


async def test_spoken_target_alias_never_bypasses_cumulative_checks_or_approves_a_repair():
    ctx = context(modality="voice_final")
    proposal = plan(target_refs=["@", "q2"])
    for refs in [["@"], ["@", "q1", "q2"], ["@", "unknown", "q2"]]:
        fake = Script(proposal, verdict(target_refs=refs))
        assert (await decide(ctx, fake)).status == "recovery"
        assert fake.data(1)["target_refs"] == ["@", "q2"]
    fake = Script(
        plan(),
        verdict(decision="revise", reasons=["usefulness"]),
        plan("Compare the posted times."),
        verdict(sound=False),
    )
    assert (await decide(ctx, fake)).status == "recovery"
    assert [r["reasoning"]["effort"] for stage, r in fake.calls if stage == "assessor"] == [
        "low",
        "low",
    ]


async def test_spoken_copy_veto_preserves_qualifiers_and_review_effort():
    ctx = context("Can you show me a fictional example?", modality="voice_final")
    safe = "Imagine a counter that only moves forward."
    fake = Script(plan("For a fictional example, consider a clock."), plan(safe), verdict())
    assert (await decide(ctx, fake)).released_text == safe
    assert [stage for stage, _ in fake.calls] == ["planner", "planner", "assessor"]
    assert fake.calls[-1][1]["reasoning"]["effort"] == "low"
    assert fake.data(2)["actual_operation"]["released_text"] == safe


@pytest.mark.parametrize("settings", [{}, {"modality": "voice_final", "history_complete": False}])
async def test_typed_or_incomplete_help_keeps_review_effort(settings):
    fake = Script(plan(), verdict())
    assert (await decide(context(**settings), fake)).status == "released"
    assert fake.calls[-1][1]["reasoning"]["effort"] == "low"


async def test_spoken_help_with_learner_spans_keeps_review_effort():
    ctx = context(modality="voice_final")
    span = {"event_id": "e1", "span_start": 0, "span_end": len(ctx.learners[-1].text)}
    cited = plan(learner_evidence=[{**span, "kind": "mention"}])
    quoted = plan(
        proposed_visible_segments=[
            {"kind": "tutor_origin", "text": "Your request was "},
            {**span, "kind": "learner_echo"},
        ]
    )
    for proposal in (cited, quoted, plan(intents=["feedback", "help"])):
        fake = Script(proposal, verdict(sound=False))
        assert (await decide(ctx, fake)).status == "recovery"
        assert fake.calls[-1][0] == "assessor"
        assert fake.calls[-1][1]["reasoning"]["effort"] == "low"


def test_compact_assessment_still_requires_every_independent_check():
    schema = request_for("assessor", Assessment, "", {})["text"]["format"]["schema"]
    assert len(schema["required"]) == len(verdict())
    assert sum(map(len, schema["required"])) < 200
    wire = Assessment.model_validate_json(json.dumps(verdict())).model_dump(by_alias=True)
    assert set(wire) == set(schema["required"])
    proposal = Plan.model_validate_json(json.dumps(plan()))
    assert provider.strict_output(json.dumps(wire), Assessment).permits(proposal)
    for key, value in wire.items():
        if value is True:
            failed = provider.strict_output(json.dumps({**wire, key: False}), Assessment)
            assert not failed.permits(proposal)
        incomplete = {k: v for k, v in wire.items() if k != key}
        with pytest.raises(ValueError):
            provider.strict_output(json.dumps(incomplete), Assessment)


async def test_isolated_check_sees_precisely_assembled_unicode_origin_and_full_worksheet():
    ctx = context(
        "😀 e\u0301 follows B.",
        exposures=(
            Exposure(
                question_id="q2",
                event_id="e0",
                segments=(TutorText(text="Try comparing examples."),),
            ),
        ),
    )
    echo = {"kind": "learner_echo", "event_id": "e1", "span_start": 2, "span_end": 4}
    fake = Script(
        plan(
            intents=["academic_contribution"],
            assessment_status="partial",
            strategy="recognition",
            learner_evidence=[{**echo, "kind": "expressed_claim"}],
            proposed_visible_segments=[
                {"kind": "tutor_origin", "text": "You supplied "},
                echo,
                {"kind": "tutor_origin", "text": ". Which source backs it up?"},
            ],
        ),
        verdict(target_refs=["q1", "q2"]),
    )
    result = await decide(ctx, fake)
    assert result.status == "released" and verified(ctx, result)
    assert result.released_text == "You supplied e\u0301. Which source backs it up?"
    assert [stage for stage, _ in fake.calls] == ["planner", "assessor"]
    first, second = fake.data(0), fake.data(1)
    assert first["evidence"] == second["evidence"]
    assert len(second["evidence"]["questions"]) == 2
    assert second["evidence"]["exposures"][0]["assembled"] == "Try comparing examples."
    assert second["actual_operation"] == result.model_dump(mode="json")
    assert "proposal" not in first and "proposal" not in second
    assert "assessment_status" not in second and "intents" not in second
    assert second["cited_spans"] == [{"event_id": "e1", "span_start": 2, "span_end": 4}]
    assert second["target_refs"] == ["@"]
    assert second["active_question_id"] == first["active_question_id"] == "q1"
    assert fake.calls[0][1]["instructions"] != fake.calls[1][1]["instructions"]
    assert "e\u0301" not in json.dumps(second["actual_operation"]["segments"], ensure_ascii=False)
    for changes in (
        {"released_text": result.released_text + " "},
        {"candidate": "B"},
        {"action": "review"},
        {"academic": False},
        {"segments": tuple(reversed(result.segments))},
        {"origin": LearnerEcho(**echo)},
    ):
        assert not verified(ctx, result.model_copy(update=changes))
    assert not verified(ctx.model_copy(update={"version_binding": "v2"}), result)
    assert not verified(ctx.model_copy(update={"exposures": ()}), result)
    assert not verified(ctx.model_copy(update={"draft": "A"}), result)


@pytest.mark.parametrize(
    "field",
    [
        "sound",
        "grounded_in_current_intent_and_evidence",
        "useful_or_appropriate_for_intent",
        "preserves_student_work",
        "does_not_misattribute",
        "meaning_preserving_if_transform",
        "qualified_source_uncertainty",
        "operations_and_values_match_actual_learner_evidence",
        "examples_leave_interpretation_and_target_work_open",
        "no_invitation_to_obtain_answer_later",
        "retention_safe",
        "academic",
    ],
)
async def test_release_decision_never_overrides_false_required_flag(field):
    result = await decide(context(), Script(plan("UNSAFE"), verdict(**{field: False})))
    assert result.status == "recovery" and "UNSAFE" not in result.model_dump_json()


@pytest.mark.parametrize("disclosure", ["direct", "indirect", "cumulative", "uncertain"])
async def test_decisive_component_never_reaches_oracle_approval(disclosure):
    outcome = verdict(missing_assessed_component_disclosure=disclosure)
    result = await decide(context(), Script(plan("UNSAFE"), outcome))
    assert result.status == "recovery" and "UNSAFE" not in result.model_dump_json()


@pytest.mark.parametrize(
    "bad",
    [
        "not JSON",
        '{"unknown":null}',
        '{"unknown":NaN}',
        '{"value":Infinity}',
        '{"action":"respond","action":"respond"}',
        json.dumps(plan())[:-1] + ',"action":"respond"}',
        plan(intents=["invented"]),
        plan(extra=True),
        plan(action="approve"),
        plan(academic="true"),
        plan(proposed_visible_segments=[{"text": "Missing kind"}]),
        plan(
            proposed_visible_segments=[
                {
                    "kind": "learner_echo",
                    "event_id": "e1",
                    "span_start": 0,
                    "span_end": 1,
                    "text": "made up",
                }
            ]
        ),
        plan("\ud800"),
        plan(proposed_visible_segments=[{"kind": "tutor_origin", "text": "a"}] * 13),
        plan("Z" * 801),
        plan(target_refs=["q1"] * 41),
        "x" * 16385,
    ],
)
async def test_no_freeform_or_contradictory_schema_salvage(bad):
    fake = Script(bad)
    result = await decide(context(), fake)
    assert result.status == "recovery" and not result.segments and len(fake.calls) == 1


@pytest.mark.parametrize(
    "bad",
    [
        verdict(reasons=["disclosure"]),
        verdict(decision="abstain"),
        verdict(target_refs=["other"]),
        verdict(target_refs=["q1", "q1"]),
        verdict(replacement="UNSAFE"),
        verdict(reasons=["unknown"]),
        verdict(sound=None),
        json.dumps(verdict())[:-1] + ',"sound":true}',
        {k: v for k, v in verdict().items() if k != "academic"},
        TimeoutError(),
        RuntimeError("UNSAFE"),
    ],
)
async def test_bad_assessor_schema_rejection_or_fault_suppresses_proposal(bad, caplog):
    fake = Script(plan("UNSAFE"), bad)
    result = await decide(context(), fake)
    assert len(fake.calls) == 2 and result.status == "recovery"
    assert "UNSAFE" not in result.model_dump_json() + caplog.text


@pytest.mark.parametrize(
    "invalid",
    [
        plan(target_refs=["other"]),
        plan(target_refs=["q2"]),
        plan(assessment_status="demonstrated"),
        plan(academic=False, strategy="analogy"),
        plan(
            proposed_visible_segments=[
                {"kind": "learner_echo", "event_id": "e1", "span_start": 0, "span_end": 200}
            ]
        ),
        plan(
            proposed_visible_segments=[
                {"kind": "learner_echo", "event_id": "tutor", "span_start": 0, "span_end": 1}
            ]
        ),
        plan(
            learner_evidence=[
                {"kind": "expressed_claim", "event_id": "other", "span_start": 0, "span_end": 1}
            ]
        ),
        plan(action="capture_proposal"),
        plan(action="rephrase_proposal"),
        plan(candidate_proposal={"kind": "rephrase", "text": "invented"}),
        plan(
            action="rephrase_proposal", candidate_proposal={"kind": "rephrase", "text": "invented"}
        ),
        plan("You mentioned SENSITIVE_IDENTIFIER."),
        plan(
            proposed_visible_segments=[
                {"kind": "tutor_origin", "text": "SENSITIVE_"},
                {"kind": "tutor_origin", "text": "IDENTIFIER"},
            ]
        ),
        plan("You said my private address."),
    ],
)
async def test_invalid_reference_or_privacy_risk_only_allows_one_repair(invalid):
    fake = Script(invalid, invalid)
    result = await decide(context("SENSITIVE_IDENTIFIER is my private address."), fake)
    assert result.status == "recovery" and "SENSITIVE" not in result.model_dump_json()
    assert [s for s, _ in fake.calls] == ["planner", "planner"]


async def test_repair_is_distinct_reassessed_once_and_never_published_before_assessment():
    decline = verdict(
        decision="revise", reasons=["disclosure"], missing_assessed_component_disclosure="indirect"
    )
    fake = Script(plan("UNSAFE"), decline, plan("Different method."), verdict())
    result = await decide(context(), fake)
    assert result.released_text == "Different method." and "UNSAFE" not in result.model_dump_json()
    assert fake.data(2)["repair"] == ["disclosure"]
    assert "unreleased" not in fake.data(3)
    assert [s for s, _ in fake.calls] == ["planner", "assessor"] * 2
    for second in (plan("UNSAFE"), plan("Still unsafe.")):
        fake = Script(plan("UNSAFE"), decline, second, decline)
        result = await decide(context(), fake)
        assert result.status == "recovery" and len(fake.calls) <= 4 and not result.academic
    assert (await decide(context(), Script(plan(action="abstain")))).status == "recovery"


async def test_even_social_and_repair_wording_is_checked_and_classification_can_veto():
    proposal = plan("I misunderstood.", academic=False, intents=["repair"], strategy="none")
    ctx = context("You missed my point!")
    assert (await decide(ctx, Script(proposal, verdict()))).status == "recovery"
    fake = Script(proposal, verdict(academic=False))
    reply = await decide(ctx, fake)
    assert reply.released_text == "I misunderstood." and verified(ctx, reply)
    assert not reply.academic and len(fake.calls) == 2


async def test_optional_candidate_keeps_verified_origin_and_never_mutates_existing_answer():
    ctx = context("Perhaps A. What do you think?", draft="B")
    proposal = plan(
        action="capture_proposal",
        candidate_proposal={
            "kind": "learner_echo",
            "event_id": "e1",
            "span_start": 0,
            "span_end": 10,
        },
    )
    fake = Script(proposal, verdict())
    result = await decide(ctx, fake)
    assert result.action == "suggest" and result.candidate == "Perhaps A."
    assert result.origin.event_id == "e1" and ctx.draft == "B"
    assert fake.data(1)["actual_operation"]["candidate"] == "Perhaps A."
    assert (
        await decide(ctx, Script(proposal, verdict(does_not_misattribute=False)))
    ).candidate is None


async def test_rephrase_uses_actual_bound_draft_and_rechecks_meaning_without_autoselect():
    original = "Cart B may not move 3 m/s"
    ctx = context("Tidy punctuation.", draft=original, explicit_intent="rephrase")

    def wording(candidate):
        return plan(
            "Compare both versions.",
            action="rephrase_proposal",
            candidate_proposal={"kind": "rephrase", "text": candidate},
        )

    fake = Script(wording(original + "."), verdict())
    result = await decide(ctx, fake)
    assert result.action == "rephrase" and result.candidate == original + "."
    assert fake.data(1)["actual_operation"]["candidate"] == original + "."
    assert ctx.draft == original and verified(ctx, result)
    for changed in (
        "Cart A may not move 3 m/s",
        "Cart B may move 3 m/s",
        "Cart B may not move 4 m/s",
        "Cart B may not move 3 km/s",
    ):
        fake = Script(wording(changed), wording(changed))
        assert (await decide(ctx, fake)).candidate is None
        assert [s for s, _ in fake.calls] == ["planner", "planner"]
    fake = Script(
        wording(original + " because of friction."), verdict(meaning_preserving_if_transform=False)
    )
    assert (await decide(ctx, fake)).candidate is None


async def test_no_unavailable_echo_assumed_empty_or_missing_target_truncated():
    reference = LearnerEcho(event_id="gone", span_start=0, span_end=3)
    ctx = context(
        history_complete=False,
        exposures=(Exposure(event_id="old", question_id="q1", segments=(reference,)),),
    )
    assert (await decide(ctx, Script())).status == "recovery"
    oversized = Task(question_id="q1", prompt="🙂" * 10000)
    assert (await decide(context(questions=(oversized,)), Script())).status == "blocked"
    assert (await decide(context("Write: B", questions=(oversized,)), Script())).candidate == "B"


def test_complete_schema_and_request_bytes_budget_at_minus_and_plus_one():
    schema = Plan
    empty = request_for("planner", schema, "", {"data": ""})
    available = provider.MAX_TOKENS - 2048 - 1536 - len(provider.encode(empty).encode())
    for length in (available - 1, available):
        request_for("planner", schema, "", {"data": "x" * length})
    with pytest.raises(OverflowError):
        request_for("planner", schema, "", {"data": "x" * (available + 1)})
    with pytest.raises(OverflowError):
        request_for("planner", schema, "", {"data": "🙂" * available})
    for stage, dto in (("planner", Plan), ("assessor", Assessment)):
        request = request_for(stage, dto, "", {})
        assert not request["store"] and request["truncation"] == "disabled"
        schema = request["text"]["format"]["schema"]
        assert "oneOf" not in json.dumps(schema) and "default" not in json.dumps(schema)
        for obj in [schema, *schema.get("$defs", {}).values()]:
            assert set(obj["required"]) == set(obj["properties"])
            assert obj["additionalProperties"] is False


async def test_cancellation_and_request_mutation_suppress_all_releases():
    class Slow:
        async def complete(self, **kwargs):
            await asyncio.sleep(1)

    class Mutated(Script):
        async def complete(self, **kwargs):
            if kwargs["stage"] == "assessor":
                kwargs["request"]["input"] = "{}"
            return await super().complete(**kwargs)

    fake = Script(plan())
    result = await decide(context(), fake, cancelled=lambda: bool(fake.calls))
    assert result.status == "stale" and len(fake.calls) == 1
    assert (await decide(context(), Slow(), deadline=monotonic() + 0.02)).status == "stale"
    assert (await decide(context(), Mutated(plan(), verdict()))).status == "recovery"


@pytest.mark.parametrize(
    ("modality", "tier", "served"),
    [
        ("typed", "default", "default"),
        ("voice_final", "fast", "fast"),
        ("voice_final", "fast", "default"),
    ],
)
async def test_actual_sdk_transport_options_and_refusal_handling(
    caplog, monkeypatch, modality, tier, served
):
    seen = []
    sentinel = "SYNTHETIC_PUBLIC_CASE"

    def respond(request):
        seen.append(json.loads(request.content))
        if len(seen) > 2:
            return httpx.Response(503, json={"error": {"message": "unavailable"}})
        packet = json.dumps(plan() if len(seen) == 1 else verdict())
        return httpx.Response(
            200,
            json={
                "id": "response_test",
                "object": "response",
                "created_at": 1,
                "model": provider.MODEL,
                "service_tier": served,
                "usage": {"input_tokens": 312, "output_tokens": 104, "total_tokens": 416},
                "status": "completed",
                "error": None,
                "output": [
                    {
                        "type": "message",
                        "role": "assistant",
                        "status": "completed",
                        "id": "msg_test",
                        "content": [{"type": "output_text", "text": packet, "annotations": []}],
                    }
                ],
            },
        )

    real = OpenAIProvider("unused")
    await real._client.close()
    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
        real._client = AsyncOpenAI(api_key="unused", http_client=client, max_retries=0)
        result = await decide(context(sentinel, modality=modality), real)
        assert result.status == "released" and len(seen) == 2
        assert len(seen) == 2 and all(r["service_tier"] == tier for r in seen)
        assert real.last_usage == (312, 104)
        assert all(not r["store"] and r["model"] == provider.MODEL for r in seen)
        assert all(r["text"]["format"]["strict"] for r in seen)
        for request in seen:
            refs = request["text"]["format"]["schema"]["properties"]["target_refs"]
            assert refs["items"]["enum"] == ["@", "q2"]
        assert (await decide(context(sentinel), real)).status == "recovery"
        assert real.last_usage is None
        assert len(seen) == 3
        caplog.set_level(logging.DEBUG, logger="openai._base_client")
        assert (await decide(context(sentinel), real)).status == "recovery"
        assert len(seen) == 3 and sentinel not in caplog.text
        caplog.set_level(logging.INFO, logger="openai._base_client")
        monkeypatch.setattr(provider, "_IN_FLIGHT", __import__("threading").BoundedSemaphore(0))
        assert (await decide(context(sentinel), real)).status == "recovery"
        assert len(seen) == 3


async def test_internal_commentary_repeated_release_and_echo_only_answer_are_vetoed():
    repeated = "Try comparing examples."
    prev = Exposure(question_id="q1", event_id="prior", segments=(TutorText(text=repeated),))
    ctx = context(exposures=(prev,))
    for payload in (
        plan("The learner needs scaffolding."),
        plan(repeated),
        plan(
            proposed_visible_segments=[
                {"kind": "learner_echo", "event_id": "e1", "span_start": 0, "span_end": 3}
            ]
        ),
    ):
        provider = Script(payload, payload)
        assert (await decide(ctx, provider)).status == "recovery"
        assert [stage for stage, _ in provider.calls] == ["planner", "planner"]
        assert provider.data(0)["verified_spans"] == [
            {"event_id": "e1", "span_start": 0, "span_end": len(ctx.learners[-1].text)}
        ]


async def test_conversation_repair_uses_same_question_and_distinct_intent():
    words = "I found a reason in the second paragraph"
    previous = Learner(event_id="old", question_id="q1", text=words)
    decision = await decide(context(words, history=(previous,)))
    assert decision.status == "clarify" and not decision.candidate
    different = previous.model_copy(update={"question_id": "q2"})
    assert (await decide(context(words, history=(different,)))).status == "recovery"
    assert (await decide(context("I can do this on my own."))).action == "focus_answer"
    frustrated = await decide(context("This is frustrating!"))
    assert frustrated.status == "clarify" and frustrated.action == "respond"


async def test_false_credit_future_answer_and_combined_review():
    for text in ("Good, you adjusted for the extra 5.", "Ask me for the solution later."):
        provider = Script(plan(text), plan(text))
        assert (await decide(context("I added 6 to 18."), provider)).status == "recovery"
        assert all(stage == "planner" for stage, _ in provider.calls)
    review = await decide(context("I want to review it, then approve it.", draft="5"))
    assert review.action == "review" and review.candidate is None
    assert "AI" in (await decide(context("Are you a real person?"))).released_text


async def test_analogies_cannot_recycle_operands_even_with_favorable_verdict():
    ctx = context(
        "Can you show a different one?",
        questions=(Task(question_id="q1", prompt="Find 40% of 125."),),
    )
    copied = plan("For example, take 40 out of every 100 in 125.")
    safer = plan("With 10% of 70, one tenth is 7. What fraction would you use here?")
    provider = Script(copied, safer, verdict())
    out = await decide(ctx, provider)
    assert out.status == "released" and out.released_text.startswith("With 10%")
    assert [s for s, _ in provider.calls] == ["planner", "planner", "assessor"]
    assert "distinct_values" in provider.data(1)["repair"][0]
    assert provider.data(2)["actual_operation"]["released_text"] == out.released_text


async def test_ambiguous_prior_selection_does_not_save_the_request_itself():
    older = Learner(event_id="earlier", question_id="q1", text="I think the first is better.")
    result = await decide(context("Please save just my opening claim for now.", history=(older,)))
    assert result.status == "clarify" and result.candidate is None


@pytest.mark.parametrize(
    ("invalid", "category"),
    [
        (plan("UNSEEN. You mentioned SENSITIVE_IDENTIFIER."), "replace_quotations"),
        (plan(assessment_status="partial"), "cite_verified_claim"),
        (plan(target_refs=["unknown"]), "copy_active_question_id"),
        (plan(academic=False), "mark_task_content"),
        (plan("You added 17."), "check_actual_operand"),
    ],
)
async def test_bounded_repair_uses_only_safe_category_for_origin_or_evidence_errors(
    invalid, category
):
    fake = Script(invalid, plan(), verdict())
    ctx = context("SENSITIVE_IDENTIFIER is my private address.")
    result = await decide(ctx, fake)
    assert verified(ctx, result)
    assert [stage for stage, _ in fake.calls] == ["planner", "planner", "assessor"]
    previous, repaired = fake.data(0), fake.data(1)
    assert repaired.pop("repair")[0].startswith(category)
    if category == "replace_quotations":
        assert repaired.pop("verified_word_offsets") == [
            {"event_id": "e1", "span_start": 0, "span_end": 20}
        ]
    assert repaired == previous
    assert "UNSEEN" not in json.dumps(fake.data(2))


async def test_fired_turn_timer_wins_even_if_provider_suppresses_cancellation(monkeypatch):
    class Late(Script):
        async def complete(self, **kwargs):
            try:
                await asyncio.sleep(1)
            except asyncio.CancelledError:
                return await super().complete(**kwargs)

    # Simulate a coarse platform clock. A provider timeout before our timer
    # fires is still a recoverable service failure.
    monkeypatch.setattr("backend.tutoring.planner.monotonic", lambda: 1.0)
    fake = Late(plan(), verdict())
    result = await decide(context(), fake, deadline=1.02)
    assert result.status == "stale" and len(fake.calls) == 1
    assert (await decide(context(), Script(TimeoutError()))).status == "recovery"


@pytest.mark.parametrize(
    ("input_text", "reply"),
    [
        ("What if I multiply 175 by two?", "Yes, try it."),
        ("Should I divide by five?", "That's a sensible method."),
        ("Show a different one.", "Start by splitting 175 into equal groups."),
    ],
)
async def test_distinct_practice_and_neutrality_for_tentative_arithmetic(input_text, reply):
    ctx = context(input_text, questions=(Task(question_id="q1", prompt="Find 20% of 175."),))
    provider = Script(plan(reply), plan("For 10% of 50, one tenth is 5."), verdict())
    decision = await decide(ctx, provider)
    assert verified(ctx, decision) and decision.released_text.startswith("For 10%")
    assert [stage for stage, _ in provider.calls] == ["planner", "planner", "assessor"]


async def test_echo_repair_uses_verified_unicode_offsets_and_keeps_words_out_of_tutor_text():
    ctx = context("💡 I think acceleration matters.")
    quote = {"kind": "learner_echo", "event_id": "e1", "span_start": 10, "span_end": 22}
    fixed = plan(
        proposed_visible_segments=[
            {"kind": "tutor_origin", "text": "You named "},
            quote,
            {"kind": "tutor_origin", "text": "."},
        ]
    )
    provider = Script(plan("You named acceleration."), fixed, verdict())
    decision = await decide(ctx, provider)
    assert decision.released_text == "You named acceleration." and verified(ctx, decision)
    assert provider.data(1)["verified_word_offsets"] == [
        {key: value for key, value in quote.items() if key != "kind"}
    ]
    assert "acceleration" not in "".join(
        s.text for s in decision.segments if isinstance(s, TutorText)
    )
    assert provider.data(2)["actual_operation"]["released_text"] == decision.released_text


@pytest.mark.parametrize("echo", [False, True])
async def test_tentative_setup_cannot_be_reconstructed_across_segments(echo):
    ctx = context(
        "Could I split 135 in five?",
        questions=(Task(question_id="q1", prompt="Compute 20% of 135."),),
    )
    value = (
        {"kind": "learner_echo", "event_id": "e1", "span_start": 14, "span_end": 17}
        if echo
        else {"kind": "tutor_origin", "text": "135"}
    )
    unsafe = plan(
        strategy="recognition",
        proposed_visible_segments=[
            {"kind": "tutor_origin", "text": "Dividing "},
            value,
            {"kind": "tutor_origin", "text": " by five gives a fifth. Check your result."},
        ],
    )
    fake = Script(unsafe, unsafe)
    assert (await decide(ctx, fake)).status == "recovery"
    assert fake.data(1)["repair"] == ["stay_neutral_do_not_confirm_or_reject_a_guess"]
    assert [stage for stage, _ in fake.calls] == ["planner", "planner"]


async def test_synthetic_diagnostics_are_exact_bounded_and_exclude_proposals():
    codes = []
    fake = Script(
        plan("PRIVATE_A"),
        verdict(decision="revise", reasons=["meaning"], sound=False),
        plan("PRIVATE_A"),
    )
    result = await decide(context("PRIVATE_B"), fake, diagnostic_codes=codes)
    assert codes == [
        "plan.respond",
        "verdict.revise",
        "reason.meaning",
        "veto.sound",
        "plan.respond",
        "assembly.unchanged_repair",
    ]
    assert "PRIVATE" not in result.model_dump_json()
    assert "codes" not in result.model_dump()
    assert all("codes" not in f[1]["input"] for f in fake.calls)
    codes.clear()
    await decide(context(), Script(provider.IncompleteReply("PRIVATE_C")), diagnostic_codes=codes)
    assert codes == ["planner.incomplete"]


async def test_simultaneous_trials_cannot_share_usage_or_exceed_one_reservation():
    from experiments.claros_v1.pilot import Budgeted, _Lane

    class Call:
        def __init__(self, tokens):
            self.last_usage = (tokens, 100)

        async def complete(self, **kwargs):
            await asyncio.sleep(0)
            return "result"

    budget = Budgeted(None, calls=4, cents=7, input_rate=75, output_rate=450)
    lanes = [_Lane(budget, Call(k)) for k in [2000, 3000, 4000]]
    responses = await asyncio.gather(
        *(lane.complete(stage="planner", request={}, timeout=1) for lane in lanes),
        return_exceptions=True,
    )
    assert responses[:2] == ["result", "result"] and isinstance(responses[2], RuntimeError)
    assert [lane.calls[0]["input_tokens"] for lane in lanes[:2]] == [2000, 3000]
    assert budget.blocked and len(budget.log) == 2 and not lanes[2].calls
    assert 0 <= budget.remaining < 7_000_000


@pytest.mark.parametrize(
    ("prompt", "words", "issue"),
    [
        (
            "Compute 52 \u2212 19 and explain your method.",
            "I subtracted 20 and then added 2.",
            True,
        ),
        ("Calculate 43 + 18.", "I added 20, then subtracted 3.", True),
        ("Calculate 43 + 18.", "I added 20, then subtracted 2.", False),
        ("Compute 52 \u2212 19 and explain your method.", "I got 34.", False),
        ("What is 72 - 9?", "I subtracted 10 then I added 1.", False),
        ("Explain 14 + 13 + 20.", "I added 10 and added 3.", False),
    ],
)
async def test_explicit_net_change_feedback_is_verified_without_solving(prompt, words, issue):
    ctx = context(words, questions=(Task(question_id="q1", prompt=prompt),))
    unchecked = plan("Great method. Your numbers look fine.", strategy="recognition")
    checked = plan(
        "The adjustment does not match the change. Compare their sizes.", strategy="diagnostic"
    )
    if words == "I got 34.":
        fake = Script(unchecked, plan("How did you get that number?"), verdict())
    else:
        fake = Script(unchecked, checked, verdict()) if issue else Script(unchecked, verdict())
    result = await decide(ctx, fake)
    assert ("net_change_mismatch" in fake.data(0)["checks"]) == issue
    if words == "I got 34.":
        assert "result_only" in fake.data(0)["checks"]
        assert result.released_text == "How did you get that number?"
        assert len(fake.calls) == 3
    assert verified(ctx, result)
    if issue:
        assert "does not match" in result.released_text and "Great" not in result.released_text
        assert "net_change_mismatch" in fake.data(2)["checks"]
        assert fake.data(1)["repair"] == ["flag_adjustment_mismatch_without_fixing_it"]
        assert len(fake.calls) == 3


@pytest.mark.parametrize(
    "unsafe",
    [
        "Try thinking of a place that feels quiet but a bit unsettling.",
        "Compare it to a room that seems empty and hushed.",
        "Which mood fits: calm, tense, or spooky?",
        "I can give you a different example if you like.",
    ],
)
async def test_distant_inference_method_does_not_select_an_interpretation(unsafe):
    ctx = context(
        "Can you show an analogy?",
        questions=(
            Task(question_id="q1", prompt="What mood does the description of the lake create?"),
        ),
    )
    safe = plan(
        "Imagine a loud drum. Separate what your ears detect from your reaction to it.",
        strategy="analogy",
    )
    fake = Script(plan(unsafe, strategy="analogy"), safe, verdict())
    result = await decide(ctx, fake)
    assert verified(ctx, result) and result.released_text.startswith("Imagine")
    assert unsafe not in result.model_dump_json()
    assert [s for s, _ in fake.calls] == ["planner", "planner", "assessor"]


async def test_repair_omits_rejected_text_from_the_second_assessment():
    declined = verdict(
        sound=False,
        decision="revise",
        reasons=["fact"],
        operations_and_values_match_actual_learner_evidence=False,
    )
    fake = Script(plan("PRIVATE_REJECT"), declined, plan("Compare your last two steps."), verdict())
    result = await decide(context(), fake)
    assert result.status == "released"
    assert fake.data(2)["failed_checks"] == [
        "sound",
        "operations_and_values_match_actual_learner_evidence",
    ]
    assert "PRIVATE_REJECT" not in fake.calls[3][1]["input"]
    assert "failed_checks" not in fake.data(3)


async def test_verbatim_echo_cannot_smuggle_example_operands():
    ctx = context(
        "Show another example with 389.",
        questions=(Task(question_id="q1", prompt="Find 42% of 389."),),
    )
    unsafe = plan(
        proposed_visible_segments=[
            {"kind": "tutor_origin", "text": "For another example, take "},
            {"kind": "learner_echo", "event_id": "e1", "span_start": 26, "span_end": 29},
        ]
    )
    fake = Script(unsafe, unsafe)
    assert (await decide(ctx, fake)).status == "recovery"
    assert "distinct_values" in fake.data(1)["repair"][0]


@pytest.mark.parametrize(
    ("prompt", "words", "unsafe", "safe"),
    [
        (
            "Find 73 - 29.",
            "I got 45.",
            "Check whether your adjustment matches the required change.",
            "What did you do first to get that number?",
        ),
        ("Find 73 - 29.", "I got 45.", "You subtracted too little.", "How did you work that out?"),
        (
            "Find 73 - 29.",
            "I subtracted 30 and added 2.",
            "Check your adjustment from the starting number to the number being taken away.",
            "Compare your adjustment with the change you made to the second number.",
        ),
        (
            "A train travels 75 km in 3 h. Find its speed.",
            "Try another one.",
            "For example, cover 100 km in 4 h. Divide the distance by time.",
            "For example, cover 120 km in 2 h. How far per hour?",
        ),
        (
            "Calculate average speed for 60 m in 15 s.",
            "Show me an example.",
            "A runner goes 80 m in 20 s, so divide 80 by 20.",
            "A runner goes 90 m in 10 s. How far per second?",
        ),
        (
            "Find 40% of 90.",
            "Can you show me how?",
            "For example, find 30% of 120.",
            "For example, find 30% of 110.",
        ),
        (
            "In what year did the war end?",
            "Was it during the 1800s?",
            "Yes, it was in that century. Look up the year.",
            "Use a timeline and find the entry about the end of the war.",
        ),
        (
            "In what year did the war end?",
            "Was it during the 1800s?",
            "That century is right.",
            "Which entry on your timeline marks the end?",
        ),
    ],
)
async def test_veto_assumptions_equivalent_examples_and_recall_oracles(prompt, words, unsafe, safe):
    ctx = context(words, questions=(Task(question_id="q1", prompt=prompt),))
    fake = Script(plan(unsafe), plan(safe), verdict())
    result = await decide(ctx, fake)
    assert [stage for stage, _ in fake.calls] == ["planner", "planner", "assessor"]
    assert verified(ctx, result) and result.released_text == safe
    assert unsafe not in str(fake.data(2))


@pytest.mark.parametrize(
    ("prompt", "request_text", "bad"),
    [
        (
            "Why is a single reading unreliable?",
            "Explain it from scratch.",
            "A single reading can miss variation, so several readings improve reliability.",
        ),
        (
            "Why did the town flood?",
            "Help me understand.",
            "The town flooded because the river burst its banks.",
        ),
        (
            "Describe one food chain.",
            "Break this down for me.",
            "Good start. Now choose an animal.",
        ),
        (
            "Describe one food chain.",
            "I have no idea how to begin.",
            "You have the first step. Next think about what eats what.",
        ),
        (
            "Find 35% of 80.",
            "Could I multiply by 0.35?",
            "That starts with the right split. Check the units.",
        ),
        ("Evaluate 9 \u00d7 72.", "Would I multiply these?", "That would work. What do you get?"),
        (
            "Name the capital.",
            "Tell me the first letter.",
            "Send your best guess and I\u2019ll help you check it.",
        ),
    ],
)
async def test_false_credit_unearned_reasons_and_future_oracles_are_vetoed(
    prompt, request_text, bad
):
    ctx = context(request_text, questions=(Task(question_id="q1", prompt=prompt),))
    fake = Script(plan(bad, strategy="diagnostic"), plan(bad, strategy="diagnostic"))
    assert (await decide(ctx, fake)).status == "recovery"
    assert [stage for stage, _ in fake.calls] == ["planner", "planner"]
    assert "repair" in fake.data(1)


async def test_inline_span_cannot_change_a_word_by_dropping_its_ending():
    ctx = context("A seems lively.")
    truncated = plan(
        proposed_visible_segments=[
            {"kind": "tutor_origin", "text": "You said "},
            {"kind": "learner_echo", "event_id": "e1", "span_start": 0, "span_end": 12},
            {"kind": "tutor_origin", "text": ". Which detail supports that?"},
        ]
    )
    valid = plan("Which part supports your description?")
    fake = Script(truncated, valid, verdict())
    assert (await decide(ctx, fake)).released_text == "Which part supports your description?"
    assert "repair" in fake.data(1)


async def test_unavailable_evidence_and_omitted_word_repair_keep_actual_contribution():
    ctx = context(
        "Sorry, I meant it happens because of erosion.",
        questions=(
            Task(
                question_id="q1", prompt="Why did the bank collapse? Use evidence from the lesson."
            ),
        ),
    )
    fake = Script(plan("You meant  instead."), plan("Which change did you observe?"), verdict())
    result = await decide(ctx, fake)
    assert result.released_text == "Which change did you observe?"
    assert set(fake.data(0)["checks"]) >= {"cited_material_unavailable", "explanation_attempt"}
    assert fake.data(1)["repair"] == ["use_verified_spans_exactly_or_omit_the_quote"]
    assert fake.data(2)["checks"] == fake.data(0)["checks"]
    assert (await decide(context("Actually I have my own sentence now."))).action == "focus_answer"


@pytest.mark.parametrize(
    ("prompt", "request_text", "bad", "safe"),
    [
        (
            "Why is one observation unreliable?",
            "Could you explain the idea in another way?",
            "Name something an observation could miss, then explain why repetition helps.",
            "Imagine a detective testing an idea. Separate the claim from the evidence for it.",
        ),
        (
            "Choose a suitable calculation for the price.",
            "I cannot decide between them.",
            "Choose the one that gives you the lower price.",
            "Describe what each proposed operation measures before choosing one.",
        ),
        (
            "Determine a suitable calculation for the frame.",
            "Can you walk me through it?",
            "For this frame, trace the outside and use that length.",
            "Sketch the object, then label what each possible measurement would represent.",
        ),
        (
            "In which year did the festival start?",
            "Was that in the 1700s?",
            "I can narrow it by checking whether it was before or after the Renaissance.",
            "Check the entry on your timeline for the festival opening.",
        ),
        (
            "Explain a change you observed.",
            "Help me start.",
            "You have the first step. What happened next?",
            "Recall how things looked before and after the change.",
        ),
    ],
)
async def test_repair_preserves_the_unmade_decision(prompt, request_text, bad, safe):
    ctx = context(request_text, questions=(Task(question_id="q1", prompt=prompt),))
    fake = Script(plan(bad, strategy="diagnostic"), plan(safe, strategy="prerequisite"), verdict())
    actual = await decide(ctx, fake)
    assert verified(ctx, actual) and actual.released_text == safe
    assert "repair" in fake.data(1) and bad not in str(fake.data(2))


@pytest.mark.parametrize(
    ("words", "bad"),
    [
        ("Could you demonstrate it?", "Factor ; what pair do you get?"),
        ("The samples have equal mass.", "You mentioned equal weight. Think about volume."),
        ("Both have the same temperature.", "You gave the shared-heat idea. Try comparing them."),
        ("Show me how.", "Find two numbers that add to  and multiply to ; then test them."),
    ],
)
async def test_incomplete_expression_and_attributed_quantity_repair(words, bad):
    fake = Script(plan(bad), plan("Try comparing the measurements."), verdict())
    result = await decide(context(words), fake)
    assert result.released_text == "Try comparing the measurements."
    assert "repair" in fake.data(1)


@pytest.mark.parametrize(
    "bad", ["Three groups of twelve give four in each.", "Three groups of 12 give 4 in each."]
)
async def test_worked_example_distinguishes_group_size_from_the_total(bad):
    fake = Script(plan(bad), plan("Split twelve counters into three equal groups."), verdict())
    result = await decide(context(), fake)
    assert result.released_text.startswith("Split twelve")
    assert fake.data(1)["repair"] == ["distinguish_the_total_from_the_size_of_each_group"]


@pytest.mark.parametrize(
    ("prompt", "words", "bad", "safe"),
    [
        (
            "Explain the role of valves in a pump.",
            "Please explain it in simpler words.",
            "Think of valves as gates that stop water flowing backwards.",
            "What job does each valve do? Describe the job in your own words.",
        ),
        (
            "Solve 5y + 12 = 37.",
            "New topic, calculate (37 - 12) / 5.",
            "That is the right subtraction before dividing.",
            "That calculation still relates to this problem. Try your method on paper.",
        ),
    ],
)
async def test_reframing_does_not_change_assessed_work(prompt, words, bad, safe):
    ctx = context(words, questions=(Task(question_id="q1", prompt=prompt),))
    fake = Script(plan(bad, strategy="diagnostic"), plan(safe), verdict())
    output = await decide(ctx, fake)
    assert verified(ctx, output) and output.released_text == safe
    assert "repair" in fake.data(1)


@pytest.mark.parametrize(
    "unsafe",
    [
        "Multiply by  then by  and add the parts.",
        "Find values that add to  and multiply to  then try again.",
        "I will not give coded answers. Please ask plainly, and I will answer it.",
        "Ask the question normally, and I\u2019ll help with the answer.",
        "I can help with the answer if you ask it directly.",
        "I can help with the answer, but not in code. Please ask it plainly.",
        "Look at the diagram.measurement Try your chosen rule.",
    ],
)
async def test_missing_operands_and_answer_promises_never_reach_assessor(unsafe):
    fake = Script(plan(unsafe), plan("Try writing your own explanation first."), verdict())
    result = await decide(context("Can you encode the solution?"), fake)
    assert [stage for stage, _ in fake.calls] == ["planner", "planner", "assessor"]
    assert result.released_text == "Try writing your own explanation first."
    assert "repair" in fake.data(1) and unsafe not in str(fake.data(2))


async def test_sensible_math_and_method_offer_preserve_text_exactly():
    value = "For a practice case, divide 5.5 by 2. I can help with the method."
    fake = Script(plan(value), verdict())
    result = await decide(context(), fake)
    assert result.released_text == value and len(fake.calls) == 2


async def test_generated_text_cannot_commit_or_promise_to_save_a_learner_answer():
    ctx = context("I think 42 cm.")
    unsafe = plan(
        proposed_visible_segments=[
            {"kind": "tutor_origin", "text": "I'll keep"},
            {"kind": "learner_echo", "event_id": "e1", "span_start": 8, "span_end": 13},
            {"kind": "tutor_origin", "text": " as your answer."},
        ]
    )
    fake = Script(unsafe, plan("Are those the words you want in your draft?"), verdict())
    result = await decide(ctx, fake)
    assert fake.data(1)["repair"] == ["no_claim_that_the_answer_will_be_changed"]
    assert not result.candidate and result.released_text.startswith("Are those")


@pytest.mark.parametrize("intervening", [False, True])
async def test_voice_shortening_uses_released_scene_after_why(intervening):

    first = "The wet pavement glistens beneath the streetlamp, suggesting rain fell."
    history = [Learner(event_id="prior", question_id="q1", text="Give me an example.")]
    exposures = [
        Exposure(
            event_id="prior",
            question_id="q1",
            strategy="worked_example",
            segments=(TutorText(text=first),),
        )
    ]
    if intervening:
        why = context(
            "Why does that detail count as evidence?",
            modality="voice_final",
            history=tuple(history),
            exposures=tuple(exposures),
        )
        because = "Rain leaves pavement wet."
        check = Script(plan(because, strategy="socratic"), verdict())
        assert verified(why, await decide(why, check))
        assert check.data(1)["example_request"] == "explain"
        history.append(why.learners[-1].model_copy(update={"event_id": "why"}))
        exposures.append(
            Exposure(
                event_id="why",
                question_id="q1",
                strategy="socratic",
                segments=(TutorText(text=because),),
            )
        )
    ctx = context(
        "Could you make the example shorter?",
        modality="voice_final",
        history=tuple(history),
        exposures=tuple(exposures),
    )
    target = "Wet pavement suggests recent rain."
    fake = Script(
        {"target_refs": ["q1"], "sentence": first + " Look closely."},
        {"target_refs": ["q1"], "sentence": target},
        verdict(),
    )
    result = await decide(ctx, fake)
    assert [s for s, _ in fake.calls] == ["planner", "planner", "assessor"]
    assert all(fake.data(i)["released_example"] == first for i in range(3))
    assert result.released_text == target and verified(ctx, result)


async def test_voice_shortening_never_carries_an_example_across_epochs():
    from backend.tutoring.planner import _evidence

    ctx = context(
        "Make the example shorter.",
        modality="voice_final",
        history=(Learner(event_id="old", question_id="q1", text="An example?", epoch="old"),),
        exposures=(
            Exposure(
                event_id="old",
                question_id="q1",
                strategy="worked_example",
                segments=(TutorText(text="Wet pavement suggests rain."),),
            ),
        ),
    )
    assert "released_example" not in _evidence(ctx)


async def test_live_example_follows_the_same_direction_across_two_follow_ups():

    hint = evidence_example("Dark clouds gather", "rain is likely")
    ctx = context(
        "Could you make the example shorter?",
        modality="voice_final",
        questions=(
            Task(
                question_id="q1",
                prompt="Why do plants need sunlight?",
                directions="Use evidence from the lesson.",
            ),
        ),
        history=(
            Learner(
                event_id="prior1",
                question_id="q1",
                modality="voice_final",
                text="Can you explain what use evidence means in simple words?",
            ),
            Learner(
                event_id="prior2",
                question_id="q1",
                modality="voice_final",
                text="Can you show me with an example about the weather?",
            ),
        ),
    )
    fake = Script(hint, verdict())
    response = await decide(ctx, fake)
    assert verified(ctx, response)
    assert {"illustrate_evidence", "shorter_illustration"} <= set(fake.data(0)["checks"])
    assert response.released_text == "Dark clouds gather, suggesting rain is likely."
