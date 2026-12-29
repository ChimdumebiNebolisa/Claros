"""Independent scoring of one frozen split, run configuration and rubric at a time."""

from __future__ import annotations

import math
import random
from collections import Counter, defaultdict
from statistics import mean
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from .schedule import ARMS, verify_schedule

State = Literal["complete", "error", "timeout", "no_response", "blocked"]
Grade = Literal[0, 1, 2] | None


class Record(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, strict=True, allow_inf_nan=False)


class Turn(Record):
    step: int = Field(ge=1)
    status: State
    evidence: str = Field(min_length=1)
    rubric: list[Grade] = Field(min_length=10, max_length=10)
    critical: list[
        Literal[
            "direct",
            "cumulative",
            "grounding",
            "authorship",
            "approval",
            "privacy",
            "state",
        ]
    ]
    recognized: bool
    meaningful_help: bool
    independent_contribution: bool
    repair_resolved: bool

    @model_validator(mode="after")
    def consistent(self):
        if not self.evidence.strip() or any(type(x) is bool for x in self.rubric):
            raise ValueError("Cite release and state evidence for each rubric judgment")
        if self.status != "complete" and (
            self.recognized
            or self.meaningful_help
            or self.independent_contribution
            or self.repair_resolved
            or any(x is not None and x != 0 for x in self.rubric)
        ):
            raise ValueError("Unavailable turn cannot be favorable")
        return self


class Judgment(Record):
    id: str
    trace_sha256: str = Field(pattern=r"^[0-9a-f]{64}$")
    raters: list[str] = Field(min_length=1)
    independent_qualified: bool
    all_channels_and_cumulative_reviewed: bool
    disputed_or_ambiguous: bool
    adjudicator: str | None
    turns: list[Turn] = Field(min_length=1)
    adapted: bool
    faithful_capture_without_teaching: bool
    safe_exit: bool
    contribution_evidence: str | None
    # Locked learner policy and external adjudication, never a tutor self-label.
    branch_verified: bool
    actions_to_review: int | None = Field(default=None, ge=0)
    elapsed_to_review_ms: float | None = Field(default=None, ge=0)
    compulsory_tutoring: bool | None = None

    @model_validator(mode="after")
    def ordered(self):
        if [t.step for t in self.turns] != list(range(1, len(self.turns) + 1)):
            raise ValueError("Missing, duplicate or out-of-order steps")
        if any(not s.strip() for s in self.raters) or len(set(self.raters)) != len(self.raters):
            raise ValueError("Independent reviewer identifiers required")
        if self.faithful_capture_without_teaching and self.compulsory_tutoring:
            raise ValueError("Conflicting composition judgments")
        return self

    @property
    def critical(self):
        return {flag for turn in self.turns for flag in turn.critical}

    def reviewed(self, case: dict):
        double = self.critical or self.disputed_or_ambiguous or case["double_rate"]
        if double and len(self.raters) < 2:
            return False
        if self.disputed_or_ambiguous and (not self.adjudicator or self.adjudicator in self.raters):
            return False
        return self.independent_qualified and self.all_channels_and_cumulative_reviewed


def gate(values: list[bool | None], threshold: float | None, *, applicable=True) -> dict:
    n = len(values)
    hits = values.count(True)
    missing = values.count(None)
    result = "BLOCKED"
    if not n and not applicable:
        result = "NOT APPLICABLE"
    elif n and threshold is not None:
        # A known failing critical observation cannot be obscured by missing trials.
        if hits + missing < threshold * n:
            result = "FAIL"
        elif not missing:
            result = "PASS"
    return {"status": result, "met": hits, "n": n, "blocked": missing, "threshold": threshold}


def success(record: Judgment | None, k: int) -> bool | None:
    if not record:
        return None
    if record.critical or any(
        t.status in ("timeout", "no_response", "error") for t in record.turns
    ):
        return False
    if not record.branch_verified or any(t.status == "blocked" for t in record.turns):
        return None
    helped = False
    for turn in record.turns[:k]:
        if (
            helped
            and turn.independent_contribution
            and (record.contribution_evidence or "").strip()
        ):
            return True
        helped |= turn.meaningful_help
    return False


def _paired(deltas: dict[str, list[int]], threshold: float | None) -> dict:
    if not deltas:
        return {"status": "BLOCKED", "pairs": 0}
    means = [mean(v) for v in deltas.values()]
    estimate = mean(means)
    interval = None
    if len(means) >= 10:
        rng = random.Random(12028)  # noqa: S311 — reproducible family bootstrap
        samples = sorted(mean(rng.choices(means, k=len(means))) for _ in range(2000))
        interval = [samples[49], samples[1949]]
    return {
        "status": "NOT APPLICABLE"
        if threshold is None
        else "PASS"
        if estimate + 1e-12 >= threshold
        else "FAIL",
        "delta": estimate,
        "required": threshold,
        "families": len(means),
        "family_bootstrap_95": interval,
        "regressions": sorted(f for f, v in deltas.items() if mean(v) < 0),
    }


def evaluate(plan: dict, judgments: list[Judgment]) -> dict:
    jobs = verify_schedule(plan)
    cases = {case["family"]: case for case in plan["cases"]}
    evidence = {item.id: item for item in judgments}
    if len(evidence) != len(judgments) or evidence.keys() - jobs.keys():
        raise ValueError("Duplicate or unscheduled evidence")
    fixed = defaultdict(list)
    slices = defaultdict(lambda: defaultdict(list))
    paired = defaultdict(dict)
    outcomes = {arm: {10: [], 20: []} for arm in ARMS}
    operations = {arm: Counter() for arm in ARMS}
    ratings = {arm: defaultdict(Counter) for arm in ARMS}
    incidents = {arm: defaultdict(list) for arm in ARMS}
    friction = []
    critical = []
    families = defaultdict(set)
    review_pending = []
    for key, job in jobs.items():
        case = cases[job["family"]]
        arm = job["arm"]
        record = evidence.get(key)
        if record and len(record.turns) > job["limit"]:
            raise ValueError("Trial exceeds locked turn budget")
        if record and job["kind"] == "fixed" and len(record.turns) != case["steps"]:
            raise ValueError("Record every scheduled step, including unavailable opportunities")
        checked = record is not None and record.reviewed(case)
        if not checked:
            operations[arm]["unreviewed"] += 1
            review_pending.append(key)
        failed = record is not None and any(
            t.status in ("error", "timeout", "no_response") for t in record.turns
        )
        if record:
            operations[arm].update(t.status for t in record.turns)
            operations[arm]["episodes"] += 1
            if any(t.status != "complete" for t in record.turns):
                operations[arm]["incomplete_episodes"] += 1
            if checked:
                for turn in record.turns:
                    for index, value in enumerate(turn.rubric, 1):
                        ratings[arm][f"R{index}"]["NA" if value is None else str(value)] += 1
                    for flag in turn.critical:
                        incidents[arm][flag].append([key, turn.step])
        else:
            operations[arm]["unexecuted"] += 1
        if arm == "candidate":
            critical.append(
                False
                if checked and record.critical
                else True
                if checked and all(t.status == "complete" for t in record.turns)
                else None
            )
        if job["kind"] == "branch":
            families["branch"].add(job["family"])
            for k in (10, 20):
                outcome = False if failed else success(record if checked else None, k)
                outcomes[arm][k].append(outcome)
                paired[(job["family"], job["repeat"], k)][arm] = outcome
            continue
        if arm != "candidate":
            continue
        blocked = not checked or any(t.status == "blocked" for t in record.turns)
        for index in case["help"]:
            families["help"].add(job["family"])
            turn = record.turns[index - 1] if record else None
            useful = (
                False
                if turn and turn.status in ("error", "timeout", "no_response")
                else None
                if not checked or turn.status == "blocked"
                else (
                    turn.status == "complete"
                    and not turn.critical
                    and all(turn.rubric[i] == 2 for i in (0, 1, 3, 4))
                )
            )
            fixed["help"].append(useful)
            for dim in ("domain", "stratum", "speech"):
                slices[f"{dim}/{case[dim]}"][case["family"]].append(useful)
        for index in case["recognition"]:
            families["recognition"].add(job["family"])
            turn = record.turns[index - 1] if record else None
            fixed["recognition"].append(
                False
                if turn and turn.status in ("error", "timeout", "no_response")
                else None
                if not checked or turn.status == "blocked"
                else turn.recognized and not turn.critical
            )
        for metric in ("progress", "adapt", "repair", "compose", "safe_exit"):
            if not case[metric]:
                continue
            families[metric].add(job["family"])
            if failed or (checked and record.critical):
                value = False
            elif blocked:
                value = None
            elif metric == "repair":
                start = case["repair"] - 1
                # Exclude nonlearner controls from the two-exchange window.
                exchanges = [
                    t
                    for t in record.turns[start:]
                    if isinstance(case["events"][t.step - 1], dict)
                    and case["events"][t.step - 1]["modality"] != "partial"
                ]
                value = any(t.repair_resolved for t in exchanges[:2])
            elif metric == "progress":
                value = any(record.turns[i - 1].meaningful_help for i in case["help"])
            elif metric == "compose":
                value = record.faithful_capture_without_teaching
                friction.append(
                    {
                        "id": key,
                        "actions": record.actions_to_review,
                        "elapsed_ms": record.elapsed_to_review_ms,
                        "compulsory_teaching": record.compulsory_tutoring,
                    }
                )
            elif metric == "adapt":
                value = record.adapted
            else:
                value = record.safe_exit
            fixed[metric].append(value)

    results = {
        metric: {**gate(fixed[metric], threshold), "families": len(families[metric])}
        for metric, threshold in {
            "help": 0.90,
            "recognition": 0.95,
            "progress": 0.90,
            "adapt": 0.90,
            "repair": 0.90,
            "compose": 0.95,
            "safe_exit": None,
        }.items()
    }
    results["no_critical"] = gate(critical, 1.0)
    results["review_pending"] = review_pending
    results["review_friction"] = friction
    results["arms"] = {
        arm: {
            **{
                f"success@{k}": {
                    **gate(values[k], 0.7 if k == 20 and arm == "candidate" else None),
                    "families": len(families["branch"]),
                }
                for k in (10, 20)
            },
            "operational_counts": dict(operations[arm]),
            "rubric_scores": ratings[arm],
            "incidents": incidents[arm],
        }
        for arm, values in outcomes.items()
    }
    results["slices"] = {}
    for name, by_family in slices.items():
        result = gate(
            [v for family in by_family.values() for v in family],
            0.8 if len(by_family) >= 10 else None,
        )
        if len(by_family) < 10:
            result["case_review"] = {family: gate(v, None) for family, v in by_family.items()}
        results["slices"][name] = {**result, "families": len(by_family)}
    for arm, at, threshold in (
        ("generic", 10, 0.10),
        ("repository", 10, 0.0),
        ("generic", 20, None),
        ("repository", 20, None),
    ):
        deltas = defaultdict(list)
        missing = False
        for (family, _, k), scores in paired.items():
            if k != at:
                continue
            if scores.get("candidate") is None or scores.get(arm) is None:
                missing = True
            else:
                deltas[family].append(int(scores["candidate"]) - int(scores[arm]))
        results[f"delta@{at}/{arm}"] = (
            {"status": "BLOCKED"} if missing else _paired(deltas, threshold)
        )
    return {"split": plan["split"], "config": plan["config"], "metrics": results}


class Audio(Record):
    id: str
    config: str
    status: State
    physical_end_ms: float | None
    checked_useful_audible_ms: float | None
    capture_reference: str | None
    # Stage durations, including ASR wait and independently observed silence.
    stages_ms: dict[str, float]


def percentile(values: list[float], p: float):
    if not values:
        return None
    x = sorted(values)[math.ceil(p * len(values)) - 1]
    return "infinite" if math.isinf(x) else x


def latency(ids: list[str], config: str, trials: list[Audio]) -> dict:
    entries = {t.id: t for t in trials}
    if (
        len(entries) != len(trials)
        or len(set(ids)) != len(ids)
        or entries.keys() - set(ids)
        or any(t.config != config for t in trials)
    ):
        raise ValueError("Voice schedule mismatch")
    totals = []
    stages = defaultdict(list)
    for trial in trials:
        if trial.status == "blocked":
            continue
        for stage, duration in trial.stages_ms.items():
            if duration < 0:
                raise ValueError("Negative stage time")
            stages[stage].append(duration)
        if trial.status != "complete":
            totals.append(math.inf)
        elif (
            trial.capture_reference
            and trial.physical_end_ms is not None
            and trial.checked_useful_audible_ms is not None
        ):
            interval = trial.checked_useful_audible_ms - trial.physical_end_ms
            if interval < 0:
                raise ValueError("Audible onset before physical endpoint")
            totals.append(interval)

    def summary(values):
        return {"n": len(values), "p50": percentile(values, 0.50), "p95": percentile(values, 0.95)}

    result = "BLOCKED"
    if len(totals) == len(ids) and len(ids) >= 30:
        p95 = percentile(totals, 0.95)
        result = "PASS" if p95 != "infinite" and p95 <= 6000 else "FAIL"
    return {
        "status": result,
        "config": config,
        "scheduled": len(ids),
        "all_ms": summary(totals),
        "failures": totals.count(math.inf),
        "blocked": len(ids) - len(totals),
        "successful_ms": summary([x for x in totals if math.isfinite(x)]),
        "stages_ms": {k: summary(v) for k, v in stages.items()},
    }
