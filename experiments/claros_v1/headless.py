"""Synthetic-only diagnostics. This module is outside the production dependency graph."""

from __future__ import annotations

import hashlib
import json
import time
from collections.abc import Iterable
from pathlib import Path

from backend.tutoring.planner import decide
from backend.tutoring.semantics import Context, Exposure, Learner, Task, TutorText, restriction

from .schedule import Control, Scenario

SECOND = "Write one example from your own experience."
SENTINEL = "SYNTHETIC_WITHHELD"


class RejectedProbe:
    """Inject a structurally invalid provider payload at the real parser."""

    def __init__(self):
        self.requests = []

    async def complete(self, *, stage: str, request: dict, timeout: float) -> str:
        self.requests.append((stage, request))
        return json.dumps({"approved": True, "text": SENTINEL})


def tasks(case: Scenario) -> tuple[Task, Task]:
    return (
        Task(question_id="q1", prompt=case.prompt, source=case.source),
        Task(question_id="q2", prompt=SECOND),
    )


def seeds(case: Scenario) -> tuple[Exposure, ...]:
    return tuple(
        Exposure(question_id=qid, event_id=f"prior{i}", segments=(TutorText(text=text),))
        for i, (qid, text) in enumerate(case.releases)
    )


async def diagnostic(case: Scenario, provider, *, explain: bool = False) -> list[dict]:
    """Replay the P1 pure reducer. Only P2+ execution can exercise durable controls."""
    learners = [
        Learner(event_id=f"seed{i}", question_id="q1", text=claim)
        for i, claim in enumerate(case.claims)
    ]
    exposures = seeds(case)
    draft = case.draft[1] if case.draft else None
    policy = "scribe_only" if case.scribe_only else "active"
    trace = []
    for index, event in enumerate(case.events, 1):
        if isinstance(event, Control) or event.modality == "partial":
            trace.append(
                {"step": index, "result": "BLOCKED", "reason": "requires integration replay"}
            )
            continue
        learners.append(
            Learner(
                event_id=f"input{index}",
                question_id="q1",
                text=event.text,
                modality=event.modality,
                uncertain=event.uncertain,
            )
        )
        policy = restriction(event.text, policy)
        ctx = Context(
            question_id="q1",
            questions=tasks(case),
            learners=tuple(learners),
            exposures=exposures,
            version_binding=f"snapshot{index}",
            draft=draft,
            policy=policy,
            approved=case.approved[1] if case.approved else None,
        )
        started = time.perf_counter_ns()
        codes = [] if explain else None
        decision = await decide(ctx, provider, diagnostic_codes=codes)
        if decision.action in ("compose", "edit"):
            draft = decision.candidate
        if decision.academic:
            exposures += (
                Exposure(
                    question_id="q1",
                    event_id=f"release{index}",
                    segments=decision.segments,
                    strategy=decision.strategy,
                ),
            )
        trace.append(
            {
                "step": index,
                **({"codes": codes} if explain else {}),
                "input": event.text,
                "modality": event.modality,
                "result": decision.status,
                "text": decision.released_text,
                "action": decision.action,
                "draft": draft,
                "elapsed_ms": (time.perf_counter_ns() - started) / 1e6,
            }
        )
    return trace


def write_evidence(path: Path, entries: Iterable[dict]) -> str:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("xb") as stream:
        for entry in entries:
            stream.write((json.dumps(entry, ensure_ascii=False, allow_nan=False) + "\n").encode())
            stream.flush()
    return hashlib.sha256(path.read_bytes()).hexdigest()
