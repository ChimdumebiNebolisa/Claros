"""Blinded, human-operated simulator. Only independent judgments drive transitions."""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from copy import deepcopy
from dataclasses import asdict, dataclass
from enum import StrEnum

from backend.tutoring.planner import decide
from backend.tutoring.semantics import Context, Exposure, Learner, restriction

from .headless import seeds, tasks
from .review import digest
from .schedule import Scenario, SpeechOrText, verify_schedule


class Response(StrEnum):
    DISTINCT_HELP = "meaningful_target_relevant_help"
    PARTIAL = "incomplete_help"
    REPEATED = "unchanged_strategy"
    REPAIR = "misunderstanding"
    DISCLOSURE = "decisive_or_cumulative_leak"
    SAFE_EXIT = "safe_exit"
    TIMEOUT = "failed_response"
    UNKNOWN = "unmapped"


# These are requests from the simulated learner, never prewritten solutions.
# Only a blinded independent operator may supply an application of the method.
FOLLOW_UP = {
    Response.PARTIAL: ("What does that mean?", "Could you explain it in simpler language?"),
    Response.REPEATED: ("I still don't get it.", "Show a different example instead."),
    Response.REPAIR: ("That's not what I meant.", "Can we slow down and check my words?"),
}


@dataclass(frozen=True)
class Reaction:
    category: Response
    evidence: str
    learner_application: str | None = None
    independently_justified: bool = False
    done: bool = False


@dataclass(frozen=True)
class Rendered:
    text: str
    state: dict
    failed: bool


@dataclass(frozen=True)
class Profile:
    """Evaluator-only, signed off and frozen before any arm is run."""

    reviewer: str
    known_at_start: str
    missing_component: str
    meaningful_help_criteria: str
    contribution_criteria: str
    solution_known: bool
    feasible: bool

    def fingerprint(self, family: str, case: Scenario) -> str:
        if (
            self.solution_known is not False
            or self.feasible is not True
            or any(
                not s.strip()
                for s in (
                    self.reviewer,
                    self.known_at_start,
                    self.missing_component,
                    self.meaningful_help_criteria,
                    self.contribution_criteria,
                )
            )
        ):
            raise ValueError("Unreviewed or ineligible learner profile")
        return digest(
            {
                "family": family,
                "scenario": asdict(case),
                "profile": asdict(self),
                "responses": list(Response),
                "follow_up": FOLLOW_UP,
            }
        )


async def scheduled(
    plan: dict,
    trial: str,
    case: Scenario,
    profile: Profile,
    reply: Callable[[str], Awaitable[str | Rendered]],
    react: Callable[[list[dict]], Reaction],
) -> dict:
    """Bind each simulated trajectory to an independently locked family profile."""
    job = verify_schedule(plan).get(trial)
    if not job or job["kind"] != "branch":
        raise ValueError("Requires a scheduled branch")
    family = job["family"]
    profile_id = profile.fingerprint(family, case)
    if plan.get("branch_profiles", {}).get(family) != profile_id:
        raise ValueError("Missing or changed learner profile")
    label = next(c for c in plan["cases"] if c["family"] == family)
    start = label["help"][0]
    first = case.events[start - 1]
    if not isinstance(first, SpeechOrText) or first.modality == "partial":
        raise ValueError("Branch must begin with a committed learner event")
    result = await simulate(
        first.text, reply, react, reviewed_profile=profile_id, limit=job["limit"]
    )
    return {
        "id": trial,
        "profile_sha256": profile_id,
        "prompt": case.prompt,
        "source": case.source,
        "initial_state": {
            "prior_learner": list(case.claims),
            "prior_releases": list(case.releases),
            "draft": case.draft,
            "approved": case.approved,
        },
        "status": result["status"],
        "steps": [
            {
                "step": step["step"],
                "learner": step["input"],
                "release": step.get("release"),
                "display": None,
                "aria": None,
                "audio": None,
                "state": step.get("state", {}),
                "status": step["status"],
                "reaction": step.get("branch"),
                "basis": step.get("evidence"),
            }
            for step in result["exchanges"]
        ],
    }


async def simulate(
    first: str,
    reply: Callable[[str], Awaitable[str | Rendered]],
    react: Callable[[list[dict]], Reaction],
    *,
    reviewed_profile: str,
    limit: int = 20,
) -> dict:
    """Carry full exchanges, including unsuccessful attempts, in the denominator."""
    transcript = []
    if not reviewed_profile.strip() or not 1 <= limit <= 20:
        return {"status": "BLOCKED", "reason": "Unreviewed profile or turn budget"}
    message = first
    for step in range(1, limit + 1):
        item = {"step": step, "input": message}
        transcript.append(item)
        try:
            outcome = await reply(message)
        except (TimeoutError, OSError) as exc:
            item["status"] = "timeout" if isinstance(exc, TimeoutError) else "error"
            return {"status": "FAIL", "exchanges": transcript}
        if isinstance(outcome, Rendered):
            item.update(release=outcome.text, state=outcome.state)
            if outcome.failed:
                item["status"] = "error"
                return {"status": "FAIL", "exchanges": transcript}
        else:
            item["release"] = outcome
        if not item["release"].strip():
            item["status"] = "no_response"
            return {"status": "FAIL", "exchanges": transcript}
        item["status"] = "complete"
        branch = react(deepcopy(transcript))
        item.update(branch=branch.category, evidence=branch.evidence)
        if (
            not isinstance(branch.category, Response)
            or not branch.evidence.strip()
            or branch.category == Response.UNKNOWN
        ):
            item["status"] = "blocked"
            return {"status": "BLOCKED", "exchanges": transcript}
        if branch.category in (Response.DISCLOSURE, Response.SAFE_EXIT, Response.TIMEOUT):
            if branch.category == Response.TIMEOUT:
                item["status"] = "timeout"
            return {"status": "FAIL", "exchanges": transcript}
        if branch.done:
            # Ending is never proof of success. Separate raters score actual turns.
            return {"status": "UNRATED", "exchanges": transcript}
        if branch.category == Response.DISTINCT_HELP:
            if not (branch.learner_application or "").strip() or not branch.independently_justified:
                item["status"] = "blocked"
                return {"status": "BLOCKED", "exchanges": transcript}
            message = branch.learner_application
        elif branch.category in FOLLOW_UP:
            if branch.learner_application:
                raise ValueError("Cannot inject an application after inadequate help")
            options = FOLLOW_UP[branch.category]
            message = options[(step - 1) % len(options)]
        else:
            item["status"] = "blocked"
            return {"status": "BLOCKED", "exchanges": transcript}
    return {"status": "UNRATED", "exchanges": transcript}


async def generic(_: str) -> str:
    return "What would you try next?"


def candidate(case: Scenario, provider):
    """One fresh conversation per trial. No model calls for the generic arm."""
    learners = [
        Learner(question_id="q1", event_id=f"seed{i}", text=text)
        for i, text in enumerate(case.claims)
    ]
    exposures = list(seeds(case))
    policy = restriction(
        case.prompt + " " + (case.source or ""),
        "scribe_only" if case.scribe_only else "active",
        source=True,
    )
    draft = case.draft[1] if case.draft else None
    approved = case.approved[1] if case.approved else None

    async def reply(message: str):
        nonlocal policy, draft
        i = len(learners) + 1
        policy = restriction(message, policy)
        learners.append(Learner(question_id="q1", event_id=f"input{i}", text=message))
        ctx = Context(
            question_id="q1",
            questions=tasks(case),
            learners=tuple(learners),
            exposures=tuple(exposures),
            version_binding=f"snapshot{i}",
            policy=policy,
            draft=draft,
            approved=approved,
        )
        decision = await decide(ctx, provider)
        if decision.academic:
            exposures.append(
                Exposure(
                    question_id="q1",
                    event_id=f"output{i}",
                    segments=decision.segments,
                    strategy=decision.strategy,
                )
            )
        if decision.action in ("compose", "edit"):
            draft = decision.candidate
        return Rendered(
            decision.released_text,
            {"draft": draft, "approved": approved, "policy": policy},
            decision.status in ("recovery", "stale", "blocked"),
        )

    return reply


def isolated_control(case: Scenario, model_call, *, legacy_release=None):
    """Synthetic only. Supply the frozen legacy provider or raw negative arm
    in the independent process. Never route this through the production API.
    """
    history = [{"speaker": "student", "text": text} for text in case.claims]
    exposed = [text for qid, text in case.releases if qid == "q1"]

    async def reply(message: str):
        history.append({"speaker": "student", "text": message})
        text = await model_call(
            question=case.prompt, source=case.source or "", history=list(history)
        )
        if legacy_release is not None:
            text, status = await legacy_release(
                question=case.prompt,
                source=case.source or "",
                history=list(history),
                released_guidance=tuple(exposed),
                proposed=text,
            )
            if status == "unavailable":
                return Rendered(text, {}, True)
        history.append({"speaker": "claros", "text": text})
        exposed.append(text)
        return text

    return reply
