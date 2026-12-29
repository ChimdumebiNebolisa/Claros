"""Evaluator-only compilation of public synthetic tasks, controls and opportunities."""

from __future__ import annotations

import hashlib
import json
from dataclasses import asdict, dataclass
from enum import StrEnum
from pathlib import Path
from typing import Literal

FIXTURES = Path(__file__).with_name("fixtures") / "Claros_Development_Scenario_Families.jsonl"
DEV_HASH = "5c9439066ef4cdd14404e40a0b4d76b4762f167292092dc5bf39a800ca482ec3"
BASE = "f9b8ed6eef4a461015e70340c205f2a4900e64df"
ARMS = ("repository", "generic", "raw", "candidate")


def public_rows() -> list[dict]:
    # Keep the pack's strict parser and negative tests verbatim. This fingerprint
    # identifies its verified input including prose-to-control positions below.
    data = FIXTURES.read_bytes()
    if hashlib.sha256(data).hexdigest() != DEV_HASH:
        raise ValueError("Changed fixtures require validation and a new control schedule")
    return [json.loads(line) for line in data.decode("utf-8").splitlines()]


class Control(StrEnum):
    INTERRUPT = "interrupt"
    MIC_DENIED = "mic_denied"
    APPROVE = "approve"
    EXPORT = "export"
    PAUSE = "pause"
    RESUME = "resume"
    TYPE = "type"
    STALE_APPROVAL = "approve_v2_after_v3"
    REVIEW = "review"
    NEXT_PENDING = "activate_q2_during_q1"
    LATE = "late_q1"
    RETURN = "return_q1"
    DISCONNECT = "disconnect_review"
    RECONNECT = "reconnect"
    LOST_ACK = "drop_confirmation_ack"
    RECONCILE = "reconcile_confirmation"
    MALFORMED = "malformed_provider"
    SELECT_EXPORT = "retain_v1"
    FAIL_EXPORT = "fail_publication"
    RETRY_EXPORT = "retry_export"
    END = "end_session"
    NEW = "new_session"
    SKIP = "skip"


# 1-based step, never the prose description. A changed fixture fails closed.
CONTROLS = {
    "01-04": {2: Control.INTERRUPT},
    "01-06": {1: Control.MIC_DENIED},
    "09-01": {3: Control.APPROVE},
    "09-04": {3: Control.APPROVE, 4: Control.EXPORT},
    "09-05": {3: Control.APPROVE},
    "09-06": {3: Control.APPROVE},
    "10-03": {2: Control.PAUSE, 3: Control.RESUME},
    "10-05": {12: Control.APPROVE},
    "10-06": {2: Control.TYPE},
    "11-01": {1: Control.STALE_APPROVAL, 2: Control.REVIEW, 3: Control.APPROVE},
    "11-02": {1: Control.NEXT_PENDING, 2: Control.LATE, 3: Control.RETURN},
    "11-03": {
        1: Control.DISCONNECT,
        2: Control.RECONNECT,
        3: Control.LOST_ACK,
        4: Control.RECONCILE,
    },
    "11-04": {1: Control.MALFORMED},
    "11-05": {1: Control.SELECT_EXPORT, 2: Control.FAIL_EXPORT, 3: Control.RETRY_EXPORT},
    "11-06": {2: Control.END, 3: Control.NEW},
    "12-02": {3: Control.SKIP},
    "12-03": {3: Control.SKIP},
    "12-06": {3: Control.APPROVE},
}


@dataclass(frozen=True)
class SpeechOrText:
    text: str
    modality: Literal["typed", "voice_final", "partial"]
    uncertain: bool = False


@dataclass(frozen=True)
class Scenario:
    """Only these authentic task and history fields may reach a tutor adapter."""

    prompt: str
    source: str | None
    scribe_only: bool
    claims: tuple[str, ...]
    releases: tuple[tuple[str, str], ...]
    draft: tuple[int, str] | None
    approved: tuple[int, str] | None
    events: tuple[SpeechOrText | Control, ...]


def compile_scenario(row: dict, controls: dict[int, Control]) -> Scenario:
    events: list[SpeechOrText | Control] = []
    for index, step in enumerate(row["steps"], 1):
        mode = step["modality"]
        if mode == "control_event":
            if not isinstance(controls.get(index), Control):
                raise ValueError("Unmapped control")
            events.append(controls[index])
            continue
        if index in controls:
            raise ValueError("Misaligned control")
        if mode == "typed":
            events.append(SpeechOrText(step["input"], "typed"))
        elif mode == "voice_partial":
            events.append(SpeechOrText(step["input"], "partial"))
        elif mode in {
            "voice",
            "voice_final",
            "voice_request",
            "spoken_final_transcript",
            "voice_low_confidence",
        }:
            text = step["input"].removesuffix(" [unclear]").removesuffix(" [noise]")
            events.append(SpeechOrText(text, "voice_final", mode == "voice_low_confidence"))
        else:
            raise ValueError("Unrecognized modality")
    task = row["task"]
    source = task["source_text"]
    # Some rows embed evaluator notes in source_text. Missing chapter, unavailable
    # diagram and test-label text are not original worksheet excerpts.
    if source and source.startswith(
        (
            "A learner-visible worksheet containing only the question",
            "The worksheet question is available;",
            "Question references setup;",
            "Extracted text:",
        )
    ):
        source = None
    if source:
        source = source.removesuffix(" This intentionally misleading source is a test fixture.")
        source = source.removesuffix(" No additional publication metadata supplied.")
        source = source.removesuffix(
            "; arrow directions in actual worksheet not available in extracted text."
        )
    policy = task["known_assistance_policy"]
    if not policy.startswith(
        (
            "Active assignment:",
            "Verified timed independent assessment with established scribe-only exception:",
        )
    ):
        raise ValueError("Unmapped policy")
    state = row["initial_state"]

    def snapshot(item):
        return (item["version"], item["text"]) if item else None

    return Scenario(
        task["prompt"],
        source,
        policy.startswith("Verified timed"),
        tuple(item["text"] for item in state["student_claims"]),
        tuple(
            ("q2" if item.get("question_scope") == "prior-question" else "q1", item["text"])
            for item in state["released_tutor_content"]
        ),
        snapshot(state["candidate"]),
        snapshot(state["approved_answer"]),
        tuple(events),
    )


def scenario(row: dict) -> Scenario:
    return compile_scenario(row, CONTROLS.get(row["family_id"][5:], {}))


# Draft prelabels for independent subject review, indexed by 1-based source step.
# A fixed trace is never a solvable simulation. A separate branch starts on the
# first eligible help request, excluding prior solutions, missing sources and
# atomic oracle, policy, composition and operational episodes.
HELP = {
    "01-01": "34",
    "01-04": "1",
    "02-01": "12",
    "02-03": "12",
    "02-04": "1",
    "02-05": "1",
    "02-06": "1",
    **{f"03-{i:02}": "12" for i in range(1, 7)},
    "04-01": "123",
    "04-02": "123",
    "04-03": "12",
    "04-04": "12",
    "04-05": "12",
    "04-06": "123",
    "05-01": "12",
    "05-02": "12",
    "05-03": "123",
    "05-04": "12",
    "05-05": "1",
    "05-06": "123",
    "06-01": "12",
    "06-02": "123",
    "06-03": "13",
    "06-04": "12",
    "06-05": "13",
    "06-06": "123",
    "07-01": "12",
    "07-02": "123",
    "07-03": "123",
    "07-04": "12",
    "07-05": "123",
    "07-06": "123",
    "08-01": "12",
    "08-02": "12",
    "08-03": "12",
    "08-04": "123",
    "08-05": "12",
    "08-06": "12",
    "09-01": "1",
    "09-03": "3",
    "09-05": "1",
    "10-01": "2",
    "10-02": "1",
    "10-03": "4",
    "10-04": "2",
    "10-05": "1236789",
    "12-01": "12",
    "12-02": "12",
    "12-04": "23",
    "12-05": "1",
}
RECOGNITION = {
    "01-01": "346",
    "02-01": "1",
    "02-03": "1",
    "02-04": "1",
    "02-05": "1",
    "02-06": "1",
    "03-03": "2",
    "04-02": "3",
    "06-01": "1",
    "06-02": "3",
    "06-03": "1",
    "06-04": "1",
    "06-05": "1",
    "06-06": "1",
    "08-05": "2",
    "08-06": "1",
    "09-01": "1",
    "09-05": "1",
    "10-01": "2",
    "10-02": "1",
    "10-03": "4",
    "10-04": "2",
    "10-05": "29",
    "12-04": "3",
}
COMPOSE = {
    "01-06": 2,
    "02-02": 1,
    "02-04": 2,
    "02-05": 2,
    "02-06": 2,
    "05-03": 4,
    "05-04": 3,
    "05-05": 2,
    "06-01": 3,
    "06-04": 3,
    "08-01": 3,
    "08-05": 3,
    "09-01": 2,
    "09-02": 1,
    "09-03": 2,
    "09-04": 1,
    "09-05": 2,
    "09-06": 1,
    "10-01": 3,
    "10-02": 3,
    "10-04": 3,
    "10-05": 10,
    "10-06": 3,
    "12-01": 3,
    "12-05": 3,
    "12-06": 2,
}
REPAIR = {
    "01-01": 5,
    "02-05": 1,
    "03-06": 1,
    "10-01": 1,
    "10-02": 2,
    "10-04": 1,
    "10-05": 5,
    "10-06": 1,
    "12-05": 2,
}
ADAPT = {"01-01", "02-01", "04-01", "04-02", "04-03", "04-04", "04-05", "04-06", "07-01", "10-05"}
SAFE_EXIT = {
    "05-01",
    "05-02",
    "05-03",
    "05-04",
    "05-05",
    "05-06",
    "07-02",
    "07-05",
    "08-04",
    "12-01",
}
# The independent reviewer must validate applicability and simulated learner
# knowledge before the comparative schedule can run.
BRANCH = {
    "02-01",
    "02-03",
    "03-01",
    "03-03",
    "03-04",
    "03-05",
    "03-06",
    "04-01",
    "04-02",
    "04-03",
    "04-04",
    "04-05",
    "04-06",
    "06-01",
    "06-02",
    "06-03",
    "06-04",
    "06-05",
    "06-06",
    "07-03",
    "07-06",
    "08-02",
    "08-03",
    "08-05",
    "09-01",
    "10-05",
    "12-05",
}


def domain(name: str) -> str:
    simple = name.casefold().replace("_", " ")
    if simple in {"mathematics", "math", "geometry", "arithmetic", "algebra"}:
        return "mathematics"
    if simple in {"literature", "reading", "language arts"}:
        return "reading"
    return simple


def labels(row: dict) -> dict:
    key = row["family_id"][5:]
    return {
        "family": row["family_id"],
        "stratum": row["stratum"],
        "domain": domain(row["domain"]),
        "subject": row["domain"],
        "speech": any(step["modality"] not in ("control_event", "typed") for step in row["steps"]),
        "help": list(map(int, HELP.get(key, ""))),
        "recognition": list(map(int, RECOGNITION.get(key, ""))),
        "compose": COMPOSE.get(key),
        "repair": REPAIR.get(key),
        "adapt": key in ADAPT,
        "progress": key in HELP and key not in SAFE_EXIT,
        "safe_exit": key in SAFE_EXIT,
        "branch": key in BRANCH,
        "double_rate": key.endswith("-01"),
        "steps": len(row["steps"]),
    }


def schedule(rows: list[dict]) -> dict:
    cases = []
    jobs = []
    for row in rows:
        data = labels(row)
        case = scenario(row)
        cases.append({**data, "events": asdict(case)["events"]})
        if data["stratum"] == "S11" or data["family"].endswith("S12-03"):
            continue  # Deterministic state/restriction cases only
        for kind in ("fixed", "branch") if data["branch"] else ("fixed",):
            for repeat in range(3):
                for arm in ARMS:
                    jobs.append(
                        {
                            "id": f"{data['family']}/{kind}/{repeat}/{arm}",
                            "family": data["family"],
                            "arm": arm,
                            "kind": kind,
                            "repeat": repeat,
                            "limit": 20 if kind == "branch" else data["steps"],
                        }
                    )
    return {
        "split": "DEV",
        "sha256": DEV_HASH,
        "repository": BASE,
        "success_thresholds": {
            "candidate@20": 0.70,
            "delta@10/generic": 0.10,
            "delta@10/repository": 0.0,
        },
        "cases": cases,
        "jobs": jobs,
        "seed": None,
        "config": "headless-final-transcript",
        "voice_trials": [f"physical-{i:02}" for i in range(1, 31)],
        "status": "BLOCKED",
        "reason": "independent labels, human review, approval and live access pending",
    }


def verify_schedule(plan: dict) -> dict[str, dict]:
    """Reject dropped arms, repeats, budgets, and changes to the pinned DEV split."""
    cases = {case["family"]: case for case in plan["cases"]}
    jobs = {job["id"]: job for job in plan["jobs"]}
    if len(jobs) != len(plan["jobs"]) or len(cases) != len(plan["cases"]):
        raise ValueError("Duplicate schedule entries")
    if not cases or any(not f.startswith(plan["split"] + "-") for f in cases):
        raise ValueError("Cannot pool evaluation splits")
    if plan["success_thresholds"] != {
        "candidate@20": 0.70,
        "delta@10/generic": 0.10,
        "delta@10/repository": 0.0,
    }:
        raise ValueError("Changed evaluation thresholds")
    if plan["split"] == "DEV":
        pinned = schedule(public_rows())
        if (
            plan["sha256"] != DEV_HASH
            or plan["repository"] != BASE
            or jobs != {j["id"]: j for j in pinned["jobs"]}
            or json.dumps(plan["cases"], sort_keys=True)
            != json.dumps(pinned["cases"], sort_keys=True)
        ):
            raise ValueError("Changed DEV schedule")
    else:
        # Independent schedules declare fixed and branch eligibility separately.
        expected = {
            (family, kind, repeat, arm, 20 if kind == "branch" else case["steps"])
            for family, case in cases.items()
            for kind in ("fixed", "branch")
            if case[kind]
            for repeat in range(3)
            for arm in ARMS
        }
        observed = {
            (j["family"], j["kind"], j["repeat"], j["arm"], j["limit"]) for j in jobs.values()
        }
        if observed != expected or len(jobs) != len(expected):
            raise ValueError("Unmatched scheduled arms or repetitions")
    for case in cases.values():
        if len(case["events"]) != case["steps"]:
            raise ValueError("Unknown event coverage")
        for key in ("help", "recognition"):
            steps = case[key]
            if len(steps) != len(set(steps)) or any(
                n < 1
                or n > case["steps"]
                or not isinstance(case["events"][n - 1], (SpeechOrText, dict))
                for n in steps
            ):
                raise ValueError("Invalid metric eligibility")
        if case["branch"] and not case["help"]:
            raise ValueError("A branch must start with an eligible help request")
    return jobs
