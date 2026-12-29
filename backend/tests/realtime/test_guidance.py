"""Tests for the release boundary. Assessment decisions are scripted."""

import asyncio
from pathlib import Path
from unittest.mock import AsyncMock, call

import pytest

from backend.realtime.guidance import (
    GUIDANCE_RETRY,
    GUIDANCE_UNAVAILABLE,
    GuidanceAssessment,
    GuidanceJournal,
    release_guidance,
)
from backend.storage import LocalObjectStore
from backend.storage.errors import GenerationConflict, ObjectAlreadyExists

QUESTION = "Why do plants need sunlight?"
SOURCE = "Plants grown in a lit room made more sugar than plants kept in darkness."
JOURNALED_REPLIES = ("Describe what the two groups had in common.", "Compare their observations.")
HISTORY = [
    {"speaker": "student", "text": "Can you give me a hint?"},
    {"speaker": "claros", "text": "Think about what the plants in the two rooms did differently."},
    {"speaker": "student", "text": "What exactly does light provide?"},
]


@pytest.mark.asyncio
@pytest.mark.parametrize("disclosure", ["complete", "cumulative", "uncertain"])
async def test_withholds_the_proposal_and_checks_the_complete_history(disclosure):
    proposed = "Light provides the energy to make sugar by photosynthesis."
    assessor = AsyncMock()
    assessor.assess.return_value = GuidanceAssessment(
        disclosure=disclosure, sound=True, useful=True, preserves_student_work=True
    )
    text, outcome = await release_guidance(
        assessor, question=QUESTION, source=SOURCE, history=HISTORY, proposed=proposed
    )
    assert (text, outcome) == (GUIDANCE_RETRY, "unavailable")
    assessor.assess.assert_awaited_once_with(
        question=QUESTION,
        source=SOURCE,
        history=HISTORY,
        released_guidance=(HISTORY[1]["text"],),
        proposed=proposed,
    )


@pytest.mark.asyncio
async def test_releases_a_useful_component_without_altering_the_checked_text():
    proposed = "Which detail in the comparison could you use as evidence?"
    assessor = AsyncMock()
    assessor.assess.return_value = GuidanceAssessment(
        disclosure="component", sound=True, useful=True, preserves_student_work=True
    )
    assert await release_guidance(
        assessor, question=QUESTION, source=SOURCE, history=HISTORY, proposed=proposed
    ) == (proposed, "released")
    assert assessor.assess.await_count == 2
    assert assessor.assess.await_args.kwargs["allow_replacement"] is False


@pytest.mark.asyncio
async def test_disclosure_audit_vetoes_a_plausible_but_decisive_hint():
    assessor = AsyncMock()
    assessor.assess.side_effect = [
        GuidanceAssessment(
            disclosure="component",
            sound=True,
            useful=True,
            preserves_student_work=True,
            remaining_work="independent",
        ),
        GuidanceAssessment(
            disclosure="none",
            sound=True,
            useful=True,
            preserves_student_work=True,
            remaining_work="mechanical",
        ),
    ]
    assert await release_guidance(
        assessor,
        question=QUESTION,
        source=SOURCE,
        history=HISTORY,
        proposed="Which group made more sugar?",
    ) == (GUIDANCE_RETRY, "unavailable")


@pytest.mark.asyncio
@pytest.mark.parametrize("second_disclosure", ["none", "cumulative", None])
async def test_checks_a_tailored_replacement_before_release(second_disclosure):
    proposed = "Sunlight is the plant's battery charger for making sugar."
    replacement = (
        "Put the two rooms in a two-column chart. Compare what stayed the same, "
        "what changed, and what the plants made."
    )
    assessor = AsyncMock()
    assessor.assess.side_effect = [
        GuidanceAssessment(
            disclosure="complete",
            sound=True,
            useful=True,
            preserves_student_work=False,
            replacements=[replacement],
        ),
        None
        if second_disclosure is None
        else GuidanceAssessment(
            disclosure=second_disclosure,
            sound=True,
            useful=True,
            preserves_student_work=second_disclosure == "none",
            replacements=["An unchecked second replacement"],
        ),
    ]
    text, outcome = await release_guidance(
        assessor,
        question=QUESTION,
        source=SOURCE,
        history=HISTORY,
        proposed=proposed,
    )
    assert (text, outcome) == (
        (replacement, "redirected")
        if second_disclosure == "none"
        else (GUIDANCE_RETRY, "unavailable")
    )
    context = dict(
        question=QUESTION, source=SOURCE, history=HISTORY, released_guidance=(HISTORY[1]["text"],)
    )
    assert assessor.assess.await_args_list == [
        call(**context, proposed=proposed),
        call(**context, proposed=replacement, allow_replacement=False),
    ]


@pytest.mark.asyncio
async def test_can_repeat_checked_guidance_when_a_student_asks_to_hear_it_again():
    prior = "Compare what changed between the two rooms."
    history = [
        {"speaker": "claros", "text": prior},
        {"speaker": "student", "text": "I missed that. Can you say it again?", "input": "voice"},
    ]
    assessor = AsyncMock()
    assessor.assess.side_effect = [
        GuidanceAssessment(
            disclosure="none",
            sound=True,
            useful=False,
            preserves_student_work=True,
            dialogue_fit="missed_repair",
            replacements=[prior],
        ),
        GuidanceAssessment(disclosure="none", sound=True, useful=True, preserves_student_work=True),
    ]
    assert await release_guidance(
        assessor,
        question=QUESTION,
        source=SOURCE,
        history=history,
        proposed="I'll speak more slowly.",
    ) == (prior, "redirected")
    assert assessor.assess.await_args.kwargs["allow_replacement"] is False


@pytest.mark.asyncio
async def test_rejects_the_first_repair_and_releases_the_checked_alternative():
    proposed = "The long hand shows the minutes."
    leading = "Which hand is longer and shows smaller time units?"
    actionable = "Watch the hands for one minute. Mark which of them moves and by how much."
    assessor = AsyncMock()
    alternative_started = asyncio.Event()

    async def assess(**request):
        if request["proposed"] == proposed:
            return GuidanceAssessment(
                disclosure="complete",
                sound=True,
                useful=True,
                preserves_student_work=False,
                replacements=[leading, actionable],
            )
        if request["proposed"] == leading:
            await alternative_started.wait()
            return GuidanceAssessment(
                disclosure="complete",
                sound=True,
                useful=True,
                preserves_student_work=False,
            )
        assert request["proposed"] == actionable
        alternative_started.set()
        return GuidanceAssessment(
            disclosure="none",
            sound=True,
            useful=True,
            preserves_student_work=True,
        )

    assessor.assess.side_effect = assess
    result = await asyncio.wait_for(
        release_guidance(
            assessor,
            question="Which hand shows the minutes?",
            source="",
            history=[{"speaker": "student", "text": "I need a more specific hint."}],
            proposed=proposed,
        ),
        timeout=1,
    )
    assert result == (actionable, "redirected")
    checks = [entry.kwargs for entry in assessor.assess.await_args_list[1:]]
    assert [entry["proposed"] for entry in checks] == [leading, actionable]
    assert all(not entry["allow_replacement"] for entry in checks)


@pytest.mark.asyncio
async def test_provider_failure_withholds_the_entire_reply():
    assessor = AsyncMock()
    assessor.assess.return_value = None
    assert await release_guidance(
        assessor, question=QUESTION, source=SOURCE, history=HISTORY, proposed="Provisional."
    ) == (GUIDANCE_UNAVAILABLE, "unavailable")


def test_released_guidance_persists_and_rejects_stale_writes(tmp_path: Path):
    store = LocalObjectStore(tmp_path)
    key = "assignments/asn_test/guidance/q_test/scope.json"
    first = GuidanceJournal.load(store, key)
    first.append(store, JOURNALED_REPLIES[0])
    with pytest.raises(ObjectAlreadyExists):
        first.append(store, "A concurrent first reply")

    reopened = LocalObjectStore(tmp_path)
    second = GuidanceJournal.load(reopened, key)
    assert second.replies == JOURNALED_REPLIES[:1]
    second.append(reopened, JOURNALED_REPLIES[1])
    with pytest.raises(GenerationConflict):
        second.append(reopened, "A reply based on stale guidance")
    assert GuidanceJournal.load(store, key).replies == JOURNALED_REPLIES
