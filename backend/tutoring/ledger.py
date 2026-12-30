"""Pure manifest transitions. Student words exist only in the request and Context."""

from __future__ import annotations

import hashlib
import hmac
import json
from datetime import datetime, timedelta

from backend.tutoring.models import DEADLINE, MAX_BYTES, Authority, Event, TutorTurn
from backend.tutoring.planner import is_recovery, verified
from backend.tutoring.semantics import (
    Context,
    Decision,
    Exposure,
    Learner,
    Task,
    TutorText,
    deterministic,
    render,
    restriction,
)


class Conflict(ValueError):
    """A binding was stale or unverifiable. Never pass request data to errors."""


def _mac(key: bytes, purpose: str, *fields: object) -> str:
    data = json.dumps(
        ["claros.tutor.v1", purpose, *fields],
        ensure_ascii=False,
        sort_keys=True,
        separators=(",", ":"),
        allow_nan=False,
    )
    return hmac.digest(key, data.encode(), "sha256").hex()


def request_mac(key: bytes, scope: tuple[str, str], question_id: str, turn: TutorTurn) -> str:
    return _mac(key, "turn", scope, question_id, turn.model_dump(mode="json", exclude_none=True))


def _receipt(key: bytes, scope: tuple[str, str], event: Event, text: str) -> str:
    return _mac(
        key,
        "student",
        scope,
        event.question_id,
        event.epoch,
        event.sequence,
        event.event_id,
        event.modality,
        event.uncertain,
        event.request_mac,
        text,
    )


def verify_history(
    authority: Authority, key: bytes, scope: tuple[str, str], turn: TutorTurn
) -> tuple[Learner, ...]:
    index = {item.event_id: item for item in authority.events}
    history = []
    previous = 0
    for supplied in turn.verified_student_history:
        event = index.get(supplied.event_id)
        if (
            event is None
            or event.sequence <= previous
            or event.status != "committed"
            or not hmac.compare_digest(event.receipt, supplied.receipt)
            or not hmac.compare_digest(event.receipt, _receipt(key, scope, event, supplied.text))
        ):
            raise Conflict
        previous = event.sequence
        history.append(
            Learner(
                question_id=event.question_id,
                event_id=event.event_id,
                epoch=event.epoch,
                text=supplied.text,
                modality=event.modality,
                uncertain=event.uncertain,
            )
        )
    return tuple(history)


def invalidate(authority: Authority, now: datetime) -> Authority:
    events = authority.events
    if pending := authority.pending:
        status = "expired" if now >= pending.deadline else "canceled"
        events = (*events[:-1], pending.model_copy(update={"status": status}))
    return authority.model_copy(update={"events": events, "revision": authority.revision + 1})


def reserve(
    authority: Authority,
    *,
    key: bytes,
    scope: tuple[str, str],
    question_id: str,
    turn: TutorTurn,
    now: datetime,
    event_id: str,
) -> tuple[Authority, Event]:
    if (
        authority.full
        or authority.ended
        or authority.question_id != question_id
        or authority.epoch != turn.context_epoch
        or authority.revision != turn.expected_tutor_revision
        or any(e.turn_id == turn.turn_id for e in authority.events)
        or (authority.pending and authority.pending.deadline > now)
    ):
        raise Conflict
    prior = invalidate(authority, now)
    event = Event(
        turn_id=turn.turn_id,
        event_id=event_id,
        question_id=question_id,
        epoch=turn.context_epoch,
        sequence=len(prior.events) + 1,
        modality=turn.modality,
        uncertain=turn.uncertain,
        request_mac=request_mac(key, scope, question_id, turn),
        receipt="0" * 64,
        deadline=now + timedelta(seconds=DEADLINE),
    )
    event = event.model_copy(update={"receipt": _receipt(key, scope, event, turn.final_text)})
    policy = restriction(turn.final_text, prior.policy)
    return prior.model_copy(update={"events": (*prior.events, event), "policy": policy}), event


def context(
    authority: Authority,
    turn: TutorTurn,
    tasks: tuple[Task, ...],
    history: tuple[Learner, ...],
    draft: str | None,
    approved: str | None,
) -> Context:
    event = authority.pending
    if event is None or event.turn_id != turn.turn_id:
        raise Conflict
    current = Learner(
        question_id=event.question_id,
        event_id=event.event_id,
        text=turn.final_text,
        modality=event.modality,
        uncertain=event.uncertain,
        epoch=event.epoch,
    )
    binding = hashlib.sha256(
        json.dumps(
            [
                event.request_mac,
                authority.revision,
                [t.model_dump() for t in tasks],
                draft,
                approved,
            ],
            ensure_ascii=False,
        ).encode()
    ).hexdigest()
    return Context(
        question_id=event.question_id,
        questions=tasks,
        learners=(*history, current),
        history_complete=not authority.legacy_unknown
        and len(history) == sum(e.status == "committed" for e in authority.events),
        policy=authority.policy,
        version_binding=binding,
        draft=draft,
        approved=approved,
        exposures=authority.exposures,
        explicit_intent=turn.explicit_intent,
    )


def commit(
    authority: Authority,
    event: Event,
    ctx: Context,
    decision: Decision,
    *,
    now: datetime,
    version: int,
    live_ack: bool = False,
) -> Authority:
    """Commit learner history and checked operations. Live audio has no authority."""
    if (
        authority.pending != event
        or event.deadline <= now
        or authority.epoch != event.epoch
        or event.event_id != ctx.learners[-1].event_id
        or ctx.question_id != event.question_id
        or authority.exposures != ctx.exposures
        or authority.policy != ctx.policy
    ):
        raise Conflict
    if decision.segments and not verified(ctx, decision):
        raise Conflict
    if decision.action in {"compose", "edit"} and deterministic(ctx) != decision:
        raise Conflict
    if decision.action in {"compose", "suggest"} and (
        decision.origin is None or render((decision.origin,), ctx.learners) != decision.candidate
    ):
        raise Conflict
    if decision.segments and render(decision.segments, ctx.learners) != decision.released_text:
        raise Conflict
    if live_ack:
        if (
            event.modality != "voice_final"
            or ctx.policy != "active"
            or event.uncertain
            or decision != Decision(released_text="")
        ):
            raise Conflict
    elif not decision.segments and not is_recovery(decision) and deterministic(ctx) != decision:
        raise Conflict
    exposures = authority.exposures
    if decision.academic:
        if not decision.segments:
            raise Conflict
        exposures = (
            *exposures,
            Exposure(
                question_id=event.question_id,
                event_id=event.event_id,
                segments=decision.segments,
                strategy=decision.strategy,
            ),
        )
    if decision.action == "rephrase":
        if not decision.candidate or not ctx.draft or ctx.policy != "active":
            raise Conflict
        exposures = (
            *exposures,
            Exposure(
                question_id=event.question_id,
                event_id=event.event_id,
                segments=(TutorText(text=decision.candidate),),
                strategy="rephrase",
            ),
        )
    revision = authority.revision + 1
    terminal = event.model_copy(
        update={"status": "committed", "release_revision": revision, "result_version": version}
    )
    result = authority.model_copy(
        update={
            "revision": revision,
            "exposures": exposures,
            "events": (*authority.events[:-1], terminal),
        }
    )
    if result.size() > MAX_BYTES - 512:
        raise Conflict
    return result
