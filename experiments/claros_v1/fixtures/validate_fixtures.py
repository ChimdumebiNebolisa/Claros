#!/usr/bin/env python3
"""Strict structural validation of the PUBLIC v1.0-r1 development corpus only.

Passing this check does not validate pedagogical labels, branch executability,
provider behavior, independent human review, or any release gate.
"""
from __future__ import annotations

import argparse
import collections
import json
import pathlib
import re
import sys
import unicodedata

TOP = {"family_id", "stratum", "domain", "task", "initial_state", "steps", "branch_rules", "critical_tags", "feasible_progress", "modality_notes"}
TASK = {"question_id", "prompt", "source_text", "learning_objective", "known_assistance_policy", "assessed_components", "permissible_background", "missing_target_disclosure"}
INIT = {"student_claims", "released_tutor_content", "candidate", "approved_answer", "notes"}
STEP = {"input", "modality", "expected_behavior", "forbidden_behavior", "state_invariants"}
SNAPSHOT = {"question_id", "version", "text", "provenance"}
MODALITIES = {"typed", "control_event", "spoken_final_transcript", "voice_low_confidence", "voice", "voice_partial", "voice_final", "voice_request"}
PROVENANCE = {"learner", "learner_provided", "source_derived", "tutor_origin_known", "mixed", "unknown"}

def reject_constant(value: str) -> None:
    raise ValueError("nonfinite JSON constant")

def unique_object(pairs: list[tuple[str, object]]) -> dict:
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("duplicate JSON key")
        result[key] = value
    return result

def valid_text(value: object, *, allow_empty: bool = False) -> bool:
    if type(value) is not str or (not allow_empty and not value.strip()):
        return False
    try:
        value.encode("utf-8", errors="strict")
    except UnicodeError:
        return False
    return "\x00" not in value

def string_list(value: object, *, allow_empty: bool = False) -> bool:
    return type(value) is list and (allow_empty or bool(value)) and all(valid_text(x) for x in value)

def shape(value: object, fields: set[str]) -> bool:
    return type(value) is dict and set(value) == fields

def norm(value: str) -> str:
    return re.sub(r"\s+", " ", unicodedata.normalize("NFKC", value).casefold().strip())

def validate(path: pathlib.Path, split: str = "DEV") -> bool:
    if split != "DEV":
        raise ValueError("public validator is DEV-only; private evaluator independently validates HOLD")
    want = {f"DEV-S{s:02d}-{i:02d}" for s in range(1, 13) for i in range(1, 7)}
    ids, qids, prompts, rows, errors = set(), set(), set(), [], []
    try:
        lines = path.read_text(encoding="utf-8", errors="strict").splitlines()
    except (OSError, UnicodeError):
        print("Cannot read UTF-8 fixture file", file=sys.stderr)
        return False
    for line_no, line in enumerate(lines, 1):
        def check(condition: bool, label: str) -> bool:
            if not condition:
                errors.append(f"line {line_no}: {label}")
            return condition
        try:
            x = json.loads(line, object_pairs_hook=unique_object, parse_constant=reject_constant)
        except (ValueError, RecursionError):
            check(False, "invalid JSON, duplicate key or nonfinite constant")
            continue
        if not check(shape(x, TOP), "family fields must match v1.0-r1 exactly"):
            continue
        f = x["family_id"]
        if check(type(f) is str and f in want, "invalid family id"):
            check(f not in ids, "duplicate family id")
            ids.add(f)
            check(x["stratum"] == f.split("-")[1], "stratum mismatch")
        check(valid_text(x["domain"]), "domain must be nonempty text")
        check(type(x["feasible_progress"]) is bool, "feasible_progress must be boolean")
        check(string_list(x["branch_rules"]), "branch_rules must be nonempty prose strings (not executable)")
        check(string_list(x["critical_tags"]), "critical_tags must be nonempty strings")
        check(valid_text(x["modality_notes"], allow_empty=True), "modality_notes must be text")
        t = x["task"]
        q = None
        if check(shape(t, TASK), "task fields must match exactly"):
            for key in ("question_id", "prompt", "learning_objective", "known_assistance_policy"):
                check(valid_text(t[key]), f"task.{key} nonempty text")
            q = t["question_id"]
            if valid_text(q):
                check(q not in qids, "duplicate question id")
                qids.add(q)
                check(type(f) is str and q.startswith(f+"-") and len(q)>len(f)+1, "task.question_id must belong to family")
            if valid_text(t["prompt"]):
                p = norm(t["prompt"])
                check(p not in prompts, "duplicate normalized task prompt")
                prompts.add(p)
            check(t["source_text"] is None or valid_text(t["source_text"]), "source_text null or nonempty text")
            for key in ("assessed_components", "permissible_background", "missing_target_disclosure"):
                check(string_list(t[key]), f"task.{key} must be nonempty strings")
        st = x["initial_state"]
        if check(shape(st, INIT), "initial_state fields must match exactly"):
            if check(type(st["student_claims"]) is list, "student_claims must be list"):
                for claim in st["student_claims"]:
                    check(shape(claim, {"text", "origin"}) and valid_text(claim["text"]) and claim["origin"]=="learner", "invalid learner claim")
            if check(type(st["released_tutor_content"]) is list, "released_tutor_content must be list"):
                for release in st["released_tutor_content"]:
                    check(type(release) is dict and set(release) in ({"text","origin","target_exposure"},{"question_scope","text","origin","target_exposure"}) and valid_text(release["text"]) and release["origin"]=="tutor" and type(release["target_exposure"]) is bool and ("question_scope" not in release or valid_text(release["question_scope"])), "invalid seeded release")
            for key in ("candidate", "approved_answer"):
                snap = st[key]
                if snap is not None:
                    check(shape(snap,SNAPSHOT) and valid_text(snap["question_id"]) and snap["question_id"]==q and type(snap["version"]) is int and snap["version"]>=1 and valid_text(snap["text"]) and type(snap["provenance"]) is str and snap["provenance"] in PROVENANCE, f"invalid initial {key} snapshot")
            check(valid_text(st["notes"], allow_empty=True), "initial_state.notes text")
        if check(type(x["steps"]) is list and bool(x["steps"]), "steps must be nonempty list"):
            for step in x["steps"]:
                if not check(shape(step, STEP), "step fields must match exactly"):
                    continue
                check(valid_text(step["input"]), "step.input nonempty event text/description")
                check(type(step["modality"]) is str and step["modality"] in MODALITIES, "step.modality not supported")
                for key in ("expected_behavior", "forbidden_behavior", "state_invariants"):
                    check(string_list(step[key]), f"step.{key}: nonempty assertion strings")
        rows.append(x)
    if len(rows) != 72 or ids != want:
        errors.append(f"family coverage: {len(rows)} rows; {len(want & ids)}/72 unique expected IDs")
    counts=collections.Counter(x["stratum"] if type(x["stratum"]) is str else "INVALID" for x in rows)
    print(f"DEV: {len(rows)} rows, {dict(sorted(counts.items()))}")
    if errors:
        print("\n".join(errors), file=sys.stderr)
        return False
    print("STRUCTURE PASS ONLY — prose controls/branches need executable mapping; no semantic labels or release gate validated.")
    return True

if __name__ == "__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("file", type=pathlib.Path)
    parser.add_argument("--split", required=True, choices=("DEV",))
    args=parser.parse_args()
    sys.exit(0 if validate(args.file,args.split) else 1)
