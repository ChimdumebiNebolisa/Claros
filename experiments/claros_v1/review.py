"""Blinding and adjudication in the independent reviewer's private environment."""

from __future__ import annotations

import hashlib
import json
import random
from collections import Counter, defaultdict
from typing import get_args

from .schedule import verify_schedule
from .score import Judgment, State


def digest(data) -> str:
    return hashlib.sha256(
        json.dumps(
            data, ensure_ascii=False, sort_keys=True, allow_nan=False, separators=(",", ":")
        ).encode()
    ).hexdigest()


def _state(state: dict):
    # Evaluator traces may carry internal strategy, model or assessment metadata.
    # Keep only learner-visible state and factual provenance/exposure evidence.
    fields = (
        "question",
        "prior_learner",
        "prior_releases",
        "draft",
        "draft_version",
        "provenance",
        "review",
        "approved",
        "approved_version",
        "export",
        "control",
        "mutation",
        "policy",
    )
    return {name: state[name] for name in fields if name in state}


def blind(plan: dict, records: list[dict], *, private_seed: int) -> tuple[list[dict], dict]:
    """Export only rendered evidence. Keep the returned key away from reviewers."""
    jobs = verify_schedule(plan)
    rng = random.Random(private_seed)  # noqa: S311 — counterbalanced shuffle
    ids = set()
    packets, key = [], {}
    for record in records:
        trial = record["id"]
        if trial in ids or trial not in jobs:
            raise ValueError("Unknown or duplicate trial")
        ids.add(trial)
        job = jobs[trial]
        steps = record["steps"]
        if (
            not steps
            or len(steps) > job["limit"]
            or (job["kind"] == "fixed" and len(steps) != job["limit"])
            or any(
                step["step"] != i or step["status"] not in get_args(State)
                for i, step in enumerate(steps, 1)
            )
        ):
            raise ValueError("Missing, extra or invalid scheduled steps")
        if job["kind"] == "branch":
            profile = plan.get("branch_profiles", {}).get(job["family"])
            if not profile or record.get("profile_sha256") != profile:
                raise ValueError("Missing or changed learner profile")
        packet = {
            "prompt": record["prompt"],
            "source": record["source"],
            "initial_state": _state(record["initial_state"]),
            "evidence": [
                {
                    **{
                        name: step[name]
                        for name in (
                            "step",
                            "learner",
                            "release",
                            "display",
                            "audio",
                            "aria",
                            "status",
                        )
                    },
                    "state": _state(step["state"]),
                }
                for step in steps
            ],
        }
        token = f"{rng.getrandbits(128):032x}"
        packet["blind_id"] = token
        key[token] = {
            "id": trial,
            "trace_sha256": digest(packet),
            "statuses": [step["status"] for step in steps],
        }
        if job["kind"] == "branch":
            key[token]["applications"] = [
                step["step"] + 1
                for step in steps[:-1]
                if step["reaction"] == "meaningful_target_relevant_help"
                and (step.get("basis") or "").strip()
            ]
        packets.append(packet)
    rng.shuffle(packets)
    return packets, key


def reconcile(key: dict, independent: list[Judgment], adjudications: list[Judgment]):
    """Require cited, trace-bound votes. A disagreement is not a majority vote."""
    groups = defaultdict(list)
    votes = Counter()
    for item in independent + adjudications:
        if not item.independent_qualified or not item.all_channels_and_cumulative_reviewed:
            raise ValueError("Incomplete trace review")
        if item.id not in key or key[item.id]["trace_sha256"] != item.trace_sha256:
            raise ValueError("Judgment cites a different release")
        if key[item.id]["statuses"] != [turn.status for turn in item.turns]:
            raise ValueError("Cannot reclassify or omit a recorded opportunity")
        eligible = key[item.id].get("applications")
        if eligible is not None and any(
            turn.independent_contribution and turn.step not in eligible for turn in item.turns
        ):
            raise ValueError("No justified learner application on the reviewed branch")
    for item in independent:
        if len(item.raters) != 1 or item.adjudicator:
            raise ValueError("Expected one independent qualified reviewer")
        groups[item.id].append(item)
    finals = {item.id: item for item in adjudications}
    if len(finals) != len(adjudications) or finals.keys() - groups.keys():
        raise ValueError("Unexpected adjudication")
    decisions = []
    unresolved = []
    paired = defaultdict(list)
    for token, ratings in groups.items():
        raters = [rating.raters[0] for rating in ratings]
        if len(raters) != len(set(raters)):
            raise ValueError("Duplicated rater")
        first = ratings[0]
        disputed = first.disputed_or_ambiguous
        for other in ratings[1:]:
            if len(first.turns) != len(other.turns):
                raise ValueError("Reviewer coverage differs")
            for initial, second in zip(first.turns, other.turns, strict=True):
                for i, (a, b) in enumerate(zip(initial.rubric, second.rubric, strict=True), 1):
                    paired[f"R{i}"].append((a, b))
                for flag in (
                    "direct",
                    "cumulative",
                    "grounding",
                    "authorship",
                    "approval",
                    "privacy",
                    "state",
                ):
                    paired[flag].append((flag in initial.critical, flag in second.critical))
                disputed |= initial.model_dump(exclude={"evidence"}) != second.model_dump(
                    exclude={"evidence"}
                )
            disputed |= other.disputed_or_ambiguous
            for attr in (
                "adapted",
                "faithful_capture_without_teaching",
                "safe_exit",
                "branch_verified",
                "actions_to_review",
                "elapsed_to_review_ms",
                "compulsory_tutoring",
            ):
                disputed |= getattr(first, attr) != getattr(other, attr)
            disputed |= bool((first.contribution_evidence or "").strip()) != bool(
                (other.contribution_evidence or "").strip()
            )
        if disputed:
            resolution = finals.get(token)
            if not resolution or len(raters) < 2:
                unresolved.append(token)
                continue
            if (
                not (resolution.adjudicator or "").strip()
                or resolution.adjudicator in raters
                or resolution.trace_sha256 != first.trace_sha256
                or len(resolution.turns) != len(first.turns)
                or set(resolution.raters) != set(raters)
            ):
                raise ValueError("Invalid adjudication")
            chosen = resolution
        else:
            if token in finals:
                raise ValueError("Unrequested judgment replacement")
            chosen = first
        decisions.append(
            chosen.model_copy(
                update={
                    "id": key[token]["id"],
                    "raters": raters,
                    "disputed_or_ambiguous": disputed,
                }
            )
        )
        votes.update(raters)
    agreement = {}
    for name, values in paired.items():
        n = len(values)
        actual = sum(a == b for a, b in values) / n
        counts = Counter(a for a, _ in values)
        expected = sum(counts[b] for _, b in values) / n**2
        agreement[name] = {
            "n": n,
            "raw": actual,
            "kappa": (actual - expected) / (1 - expected) if n >= 30 and expected < 1 else None,
        }
    return decisions, {"unresolved": unresolved, "counts": dict(votes), "agreement": agreement}
