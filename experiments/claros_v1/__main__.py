"""Offline by default. All output is for isolated synthetic evaluation only."""

from __future__ import annotations

import argparse
import asyncio
import json
from collections import Counter
from pathlib import Path

from .headless import RejectedProbe, diagnostic, write_evidence
from .schedule import DEV_HASH, public_rows, scenario, schedule


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=["schedule", "diagnostic", "exercise"])
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    rows = public_rows()
    if args.command == "schedule":
        plan = schedule(rows)
        print("Synthetic families", len(rows), "scheduled model/control jobs", len(plan["jobs"]))
        print(write_evidence(args.output, [plan]))
        return
    counts = Counter()

    def results():
        for row in rows:
            entry = {
                "family": row["family_id"],
                "layer": "L0",
                "fixture_sha256": DEV_HASH,
                "semantic_gate": "BLOCKED",
                "provider": "synthetic-rejected-probe",
            }
            case = scenario(row)
            try:
                if args.command == "diagnostic":
                    entry["steps"] = asyncio.run(diagnostic(case, RejectedProbe()))
                    entry["status"] = "DIAGNOSTIC"
                else:
                    from .integration import exercise

                    entry["steps"] = []
                    exercise(case, entry["steps"])
                    entry["status"] = "PASS"
            except Exception as exc:
                entry.update(status="FAIL", failure=type(exc).__name__)
            counts[entry["status"]] += 1
            yield entry

    print(write_evidence(args.output, results()))
    print(json.dumps(counts))
    if counts["FAIL"]:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
