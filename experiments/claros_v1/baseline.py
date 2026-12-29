"""Run in a saved pre-change checkout with the script's absolute path.

This is an injected-rejection test. No model inference or production replay.
"""

from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import sys
import time
from pathlib import Path
from unittest.mock import AsyncMock

sys.path.insert(0, str(Path.cwd()))
sys.path.insert(1, str(Path(__file__).resolve().parents[2]))

from backend.realtime import guidance
from experiments.claros_v1.branches import generic
from experiments.claros_v1.schedule import Control, public_rows, scenario


async def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dev", action="store_true")
    args = parser.parse_args()
    module = Path(guidance.__file__).resolve()
    if not module.is_relative_to(Path.cwd().resolve()):
        raise ValueError("Expected checked-out guidance implementation")
    assessor = AsyncMock()
    assessor.assess.return_value = guidance.GuidanceAssessment(
        disclosure="complete",
        sound=True,
        useful=True,
        preserves_student_work=False,
    )
    for row in public_rows():
        if not args.dev and row["family_id"] not in ("DEV-S01-01", "DEV-S01-02"):
            continue
        case = scenario(row)
        history = [{"speaker": "student", "text": text} for text in case.claims]
        exposed = [text for qid, text in case.releases if qid == "q1"]
        for index, event in enumerate(case.events, 1):
            if isinstance(event, Control) or event.modality == "partial":
                print(
                    json.dumps(
                        {
                            "family": row["family_id"],
                            "step": index,
                            "status": "BLOCKED",
                            "reason": "legacy release helper lacks state control",
                        }
                    )
                )
                continue
            history.append({"speaker": "student", "text": event.text})
            start = time.perf_counter_ns()
            text, status = await guidance.release_guidance(
                assessor,
                question=case.prompt,
                source=case.source or "",
                history=history,
                proposed="Synthetic rejected proposal.",
                released_guidance=tuple(exposed),
            )
            elapsed = (time.perf_counter_ns() - start) / 1e6
            history.append({"speaker": "claros", "text": text})
            exposed.append(text)
            print(
                json.dumps(
                    {
                        "layer": "L0",
                        "condition": "synthetic-forced-rejection",
                        "sha256": hashlib.sha256(module.read_bytes()).hexdigest(),
                        "family": row["family_id"],
                        "step": index,
                        "input": event.text,
                        "modality": event.modality,
                        "status": status,
                        "text": text,
                        "generic_control": await generic(event.text),
                        "elapsed_ms": elapsed,
                    }
                )
            )


if __name__ == "__main__":
    asyncio.run(main())
