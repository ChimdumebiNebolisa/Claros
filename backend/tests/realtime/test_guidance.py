"""Tests for the release boundary. Assessment decisions are scripted."""

from unittest.mock import AsyncMock

import pytest

from backend.realtime.guidance import (
    GUIDANCE_UNAVAILABLE,
    SOURCE_MOVES,
    GuidanceAssessment,
    release_guidance,
)

QUESTION = "Why do plants need sunlight?"
SOURCE = "Plants grown in a lit room made more sugar than plants kept in darkness."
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
    assert (text, outcome) == (SOURCE_MOVES[0], "redirected")
    assessor.assess.assert_awaited_once_with(
        question=QUESTION, source=SOURCE, history=HISTORY, proposed=proposed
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


@pytest.mark.asyncio
async def test_provider_failure_withholds_the_entire_reply():
    assessor = AsyncMock()
    assessor.assess.return_value = None
    assert await release_guidance(
        assessor, question=QUESTION, source=SOURCE, history=HISTORY, proposed="Provisional."
    ) == (GUIDANCE_UNAVAILABLE, "unavailable")
