"""Synthetic deterministic tests for RT01/03/04/07/08/11."""

from datetime import UTC, datetime, timedelta

import pytest
from pydantic import ValidationError

from backend.tutoring import ledger, planner
from backend.tutoring.models import Authority, StudentEvidence, TutorTurn
from backend.tutoring.semantics import Decision, LearnerEcho, Task, TutorText, deterministic

NOW = datetime(2040, 1, 1, tzinfo=UTC)
KEY = b"test signing key"
SCOPE = ("owner", "assignment")
START = Authority(epoch="epoch", question_id="q")
TASKS = (Task(question_id="q", prompt="How do you compare fractions?"),)
TURN = TutorTurn(
    turn_id="t1",
    assignment_version=1,
    expected_tutor_revision=0,
    context_epoch="epoch",
    modality="typed",
    final_text="I kept ½ 📐",
)


def reserved(turn=TURN):
    return ledger.reserve(
        START, key=KEY, scope=SCOPE, question_id="q", turn=turn, now=NOW, event_id="e1"
    )


def test_exact_echo_without_learner_text_and_reuse():
    root, event = reserved()
    ctx = ledger.context(root, TURN, TASKS, (), None, None)
    segments = (
        TutorText(text="You mentioned "),
        LearnerEcho(event_id="e1", span_start=7, span_end=10),
    )
    decision = Decision(released_text="You mentioned ½ 📐", segments=segments, academic=True)
    with pytest.raises(ledger.Conflict):
        ledger.commit(
            root,
            event,
            ctx,
            decision.model_copy(update={"released_text": "different"}),
            now=NOW,
            version=1,
        )
    # An echo seed models an existing authorized release, never a semantic pass.
    with pytest.raises(ledger.Conflict):
        ledger.commit(root, event, ctx, decision, now=NOW, version=1)
    decision = decision.model_copy(update={"checked_binding": planner._binding(ctx, decision)})
    saved = ledger.commit(root, event, ctx, decision, now=NOW, version=1)
    assert saved.revision == 2 and saved.exposures[0].segments == segments
    assert "½" not in saved.model_dump_json() and "I kept" not in saved.model_dump_json()
    prior = StudentEvidence(event_id=event.event_id, text=TURN.final_text, receipt=event.receipt)
    next_turn = TURN.model_copy(
        update={
            "turn_id": "t2",
            "expected_tutor_revision": 2,
            "final_text": "Use what I just said",
            "verified_student_history": [prior],
        }
    )
    for scope in (("other", "assignment"), ("owner", "other")):
        with pytest.raises(ledger.Conflict):
            ledger.verify_history(saved, KEY, scope, next_turn)
    for evidence in ([prior, prior], [prior.model_copy(update={"text": "I kept ¼ 📐"})]):
        with pytest.raises(ledger.Conflict):
            ledger.verify_history(
                saved,
                KEY,
                SCOPE,
                next_turn.model_copy(update={"verified_student_history": evidence}),
            )
    history = ledger.verify_history(saved, KEY, SCOPE, next_turn)
    root, _ = ledger.reserve(
        saved, key=KEY, scope=SCOPE, question_id="q", turn=next_turn, now=NOW, event_id="e2"
    )
    assert (
        deterministic(ledger.context(root, next_turn, TASKS, history, None, None)).candidate
        == TURN.final_text
    )
    assert deterministic(ledger.context(root, next_turn, TASKS, (), None, None)).status == "clarify"


def test_expiry_cancel_and_forged_edit_cannot_commit():
    root, event = reserved()
    ctx = ledger.context(root, TURN, TASKS, (), None, None)
    for authority, now in (
        (root, event.deadline),
        (ledger.invalidate(root, NOW), NOW),
        (root.model_copy(update={"epoch": "q2"}), NOW),
    ):
        with pytest.raises(ledger.Conflict):
            ledger.commit(
                authority,
                event,
                ctx,
                Decision(status="recovery", released_text="retry"),
                now=now,
                version=1,
            )
    with pytest.raises(ledger.Conflict):
        ledger.commit(
            root,
            event,
            ctx,
            Decision(action="edit", candidate="invented", released_text="ok"),
            now=NOW,
            version=1,
        )
    assert ledger.invalidate(root, NOW + timedelta(seconds=10)).events[0].status == "expired"


@pytest.mark.parametrize("count", [511, 512, 513])
def test_metadata_limit(count):
    _, event = reserved()
    events = tuple(
        event.model_copy(
            update={
                "sequence": i + 1,
                "turn_id": f"t{i}",
                "event_id": f"e{i}",
                "status": "committed",
                "release_revision": 2 * (i + 1),
                "result_version": 1,
            }
        )
        for i in range(count)
    )
    if count > 512:
        with pytest.raises(ValidationError):
            Authority(revision=count * 2, events=events)
    else:
        assert Authority(revision=count * 2, events=events).full == (count == 512)


@pytest.mark.parametrize("length", [8191, 8192, 8193])
def test_byte_limit(length):
    data = TURN.model_dump() | {"final_text": "界" * 2730 + "x" * (length - 8190)}
    if length > 8192:
        with pytest.raises(ValidationError):
            TutorTurn(**data)
    else:
        assert TutorTurn(**data).final_text == data["final_text"]


def test_malformed_committed_reservation_cannot_count_as_a_release():
    _, reserved_event = reserved()
    invalid = reserved_event.model_copy(update={"status": "committed"})
    with pytest.raises(ValidationError, match="Inconsistent authority event"):
        Authority(revision=2, events=(invalid,))
