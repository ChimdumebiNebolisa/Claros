"""Build a public-only, per-family trace index. Never ingest a private corpus."""

from __future__ import annotations

import argparse
import csv
import json
import re
from collections import Counter, defaultdict
from pathlib import Path

from .schedule import DEV_HASH, Control, public_rows, scenario

SUITE = "backend/tests/tutoring/test_development.py"
RUNNER = "experiments/claros_v1/integration.py"
PURE = "backend/tutoring/planner.py"
SOURCE = "experiments/claros_v1/fixtures/Claros_Development_Scenario_Families.jsonl"


def indexed(path: Path, ids: set[str], *, live=False):
    groups = defaultdict(list)
    if not path.exists():
        return groups
    data = path.read_bytes()
    lines = data.splitlines()
    if live and lines and not data.endswith(b"\n"):
        lines.pop()  # Writer still appending a record
    for i, raw in enumerate(lines, 1):
        row = json.loads(raw)
        if live and i == 1:
            if row.get("fixture_sha256") != DEV_HASH or row.get("families") != sorted(ids):
                raise ValueError("Expected the complete pinned DEV schedule")
            continue
        family = row["family"]
        if family not in ids or row.get("fixture_sha256", DEV_HASH) != DEV_HASH:
            raise ValueError("Unexpected evidence identity")
        groups[family].append((i, row))
    return groups


def link(name, entries):
    if not entries:
        return ""
    first, last = entries[0][0], entries[-1][0]
    return f"{name}#L{first}" + (f"-L{last}" if last != first else "")


def counts(values):
    return ", ".join(f"{key}={n}" for key, n in sorted(Counter(values).items()))


def family_rows(directory: Path, live_name: str, log_name: str):
    rows = public_rows()
    ids = {row["family_id"] for row in rows}
    baseline_name = "fallback-head-dev.jsonl"
    api_name = "exercise-P5.jsonl"
    baseline = indexed(directory / baseline_name, ids)
    api = indexed(directory / api_name, ids)
    live = indexed(directory / live_name, ids, live=True)
    checker_name = "legacy-live.jsonl"
    checker = []
    if (directory / checker_name).is_file():
        first, *records = (directory / checker_name).read_bytes().splitlines()
        header = json.loads(first)
        if header["family"] != rows[0]["family_id"] or header["steps"] != len(rows[0]["steps"]):
            raise ValueError("Unexpected legacy diagnostic")
        checker = [(i, json.loads(raw)) for i, raw in enumerate(records, 2)]
    log = (
        (directory / log_name).read_text(encoding="utf-8")
        if (directory / log_name).exists()
        else ""
    )
    # Only the dedicated complete file run qualifies. Do not promote a partial
    # rerun, pass-by-collection, or a smoke-only run to a passing family.
    suite_pass = re.search(r"\b(\d+) passed\b", log)
    complete = bool(
        suite_pass
        and int(suite_pass[1]) == 83  # Dedicated suite, 72 base + 11 extended/harness
        and not re.search(
            r"\b(?:failed|skipped|error|errors|deselected|xfailed|xpassed)\b", log, re.I
        )
    )
    for line, row in enumerate(rows, 1):
        family = row["family_id"]
        case = scenario(row)
        steps = row["steps"]
        old = baseline[family]
        current = api[family]
        observed = live[family]
        if len(current) > 1 or len(observed) > 1:
            raise ValueError("Duplicate family trace")
        api_record = current[0][1] if current else {}
        l0 = "BLOCKED"
        if (
            api_record.get("status") == "FAIL"
            or f"FAILED {SUITE}::test_development_family[{family}]" in log
        ):
            l0 = "FAIL"
        elif (
            complete
            and api_record.get("status") == "PASS"
            and len(api_record["steps"]) == len(steps)
        ):
            l0 = "PASS"
        live_record = observed[0][1] if observed else {}
        turns = live_record.get("steps", [])
        calls = live_record.get("calls", [])
        actual = Counter(step["result"] for step in turns)
        if len(turns) > len(steps):
            raise ValueError("Unexpected extra live steps")
        old_counts = counts(entry["status"] for _, entry in old)
        inputs = []
        expected = []
        invariants = []
        for index, (step, event) in enumerate(zip(steps, case.events, strict=True), 1):
            modality = event.value if isinstance(event, Control) else step["modality"]
            inputs.append(f"{index}. [{modality}] {step['input']}")
            expected.append(f"{index}. {' / '.join(step['expected_behavior'])}")
            invariants.append(f"{index}. {' / '.join(step['state_invariants'])}")
        yield {
            "family_id": family,
            "stratum": row["stratum"],
            "domain": row["domain"],
            "public_fixture": f"{SOURCE}#L{line}",
            "task": case.prompt,
            "inputs_and_controls": "\n".join(inputs),
            "required_observations": "\n".join(expected),
            "invariants": "\n".join(invariants),
            "test_id": f"{SUITE}::test_development_family[{family}]",
            "implementation": f"{RUNNER} | backend/tutoring/engine.py | {PURE}",
            "L0_status": l0,
            "L0_suite": log_name,
            "L0_smoke": link(api_name, current),
            "L0_scope": "Synthetic controls, real CAS and rejected provider. Audio is simulated.",
            "L0_smoke_counts": counts(
                step.get("status", "control") for step in api_record.get("steps", [])
            ),
            "baseline_forced_rejection": link(baseline_name, old),
            "baseline_counts": old_counts,
            "baseline_scope": "HEAD helper, synthetic forced rejection. No full live baseline.",
            "legacy_checker_only_generic_proposal": link(checker_name, checker)
            if line == 1
            else "",
            "legacy_checker_counts": counts(r["status"] for _, r in checker) if line == 1 else "",
            "live_diagnostic": link(live_name, observed),
            "live_record": live_record.get("status", "PENDING"),
            "live_reason": live_record.get("reason", ""),
            "provider_failures": counts(c["failure"] for c in calls if c.get("failure")),
            "scheduled_steps": len(steps),
            "reported_steps": len(turns),
            "missing_steps": len(steps) - len(turns),
            "released_including_deterministic": actual["released"],
            "clarify": actual["clarify"],
            "recovery": actual["recovery"],
            "policy_or_capacity_block": actual["blocked"],
            "stale": actual["stale"],
            "control_or_partial_BLOCKED": actual["BLOCKED"],
            "provider_calls": len(calls),
            "provider_statuses": counts(c["status"] for c in calls),
            "independent_semantic_gate": "BLOCKED",
            "comparative_gate": "BLOCKED",
            "reason": "No independently rated locked trials or matched live controls.",
        }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--evidence", type=Path, default=Path(".local/reconstruction"))
    parser.add_argument("--live", default="dev-live.jsonl")
    parser.add_argument("--suite", default="dev-test-3.log")
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    output = args.output or args.evidence / "families.csv"
    rows = list(family_rows(args.evidence, args.live, args.suite))
    with output.open("w", newline="", encoding="utf-8-sig") as stream:
        writer = csv.DictWriter(stream, fieldnames=rows[0].keys())
        writer.writeheader()
        writer.writerows(rows)
    print(len(rows), "DEV families", counts(r["L0_status"] for r in rows))
    print("Diagnostic records", counts(r["live_record"] for r in rows))
    print("Missing steps", sum(r["missing_steps"] for r in rows))


if __name__ == "__main__":
    main()
