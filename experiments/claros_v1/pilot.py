"""Bounded synthetic pilot using the production planner and assessor.

A separate explicit budget is required for each invocation. A timed-out call
still consumes its full reservation. Never infer authorization from a key.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import math
import time
from pathlib import Path

from backend.config import Settings
from backend.tutoring.prompts import VERSION
from backend.tutoring.provider import MAX_OUTPUT, MAX_TOKENS, MODEL, IncompleteReply, OpenAIProvider

from .headless import diagnostic
from .schedule import DEV_HASH, public_rows, scenario

PILOT = ("DEV-S01-01", "DEV-S01-02", "DEV-S02-01", "DEV-S04-03")


# Prescheduled diagnostic retest after operation grounding and operand guards.
# All earlier outcomes remain in the original full fixed diagnostic.
RECHECK = ("DEV-S01-01", "DEV-S03-05", "DEV-S04-02", "DEV-S06-01", "DEV-S07-03", "DEV-S07-06")


class Budgeted:
    def __init__(self, provider, *, calls: int, cents: int, input_rate: int, output_rate: int):
        self.provider = provider
        self.remaining = cents * 1_000_000
        self.calls = calls
        self.rates = (input_rate, output_rate)  # cents per million tokens
        self.log = []
        self.blocked = False

    async def complete(self, *, stage: str, request: dict, timeout: float) -> str:
        return await self.meter(self.provider, stage, request, timeout, self.log)

    async def meter(self, provider, stage, request, timeout, calls):
        # Reserve against one shared balance before yielding to the provider.
        # Each lane has a separate client and hence independent last_usage.
        requested = request.get("service_tier", "default")
        if requested not in {"default", "priority"}:
            raise ValueError("Unpriced service tier")
        maximum = MAX_TOKENS * self.rates[0] + MAX_OUTPUT[stage] * self.rates[1]
        reserve = math.ceil(maximum * (2 if requested == "priority" else 1) * 1.10)
        if self.blocked or len(self.log) >= self.calls or reserve > self.remaining:
            self.blocked = True
            raise RuntimeError("Pilot cost or call ceiling")
        self.remaining -= reserve
        entry = {
            "stage": stage,
            "requested_tier": requested,
            "reserved_cents": reserve / 1e6,
            "status": "error",
        }
        started = time.monotonic()
        self.log.append(entry)
        if calls is not self.log:
            calls.append(entry)
        try:
            text = await provider.complete(stage=stage, request=request, timeout=timeout)
            served = getattr(provider, "last_service_tier", None)
            if served not in {None, "default", requested}:
                raise RuntimeError("Service tier outside reservation")
            entry["served_tier"] = served
            if usage := getattr(provider, "last_usage", None):
                if (
                    not isinstance(usage, tuple)
                    or len(usage) != 2
                    or any(type(n) is not int or n <= 0 for n in usage)
                    or usage[0] > MAX_TOKENS
                    or usage[1] > MAX_OUTPUT[stage]
                ):
                    raise RuntimeError("Provider metering outside reservation")
                entry["input_tokens"], entry["output_tokens"] = usage
                actual = usage[0] * self.rates[0] + usage[1] * self.rates[1]
                if (served or requested) == "priority":
                    actual *= 2
                entry["estimated_cents"] = actual / 1e6
                # Retain a 10% margin on every completed, metered call.
                self.remaining += reserve - math.ceil(actual * 1.10)
            entry["status"] = "received"
            return text
        except IncompleteReply:
            # No extra attempt. Record failed opportunity and retain its full budget.
            entry["status"] = "incomplete"
            raise
        except (TimeoutError, asyncio.CancelledError):
            entry["status"] = "timeout_or_cancel"
            raise
        except Exception as exc:
            entry["failure"] = type(exc).__name__
            self.blocked = True
            raise
        finally:
            entry["elapsed_ms"] = round((time.monotonic() - started) * 1000)


class _Lane:
    def __init__(self, meter, provider):
        self.meter, self.provider = meter, provider
        self.calls = []

    async def complete(self, *, stage, request, timeout):
        return await self.meter.meter(self.provider, stage, request, timeout, self.calls)


async def run(args):
    rows = [r for r in public_rows() if r["family_id"] in PILOT]
    if tuple(r["family_id"] for r in rows) != PILOT or sum(len(r["steps"]) for r in rows) != 16:
        raise SystemExit("Unexpected pilot schedule")
    if args.dev:
        rows = public_rows()
    elif args.recheck:
        rows = [r for r in public_rows() if r["family_id"] in RECHECK]
        if tuple(r["family_id"] for r in rows) != RECHECK:
            raise SystemExit("Unexpected retest schedule")
    scheduled = [r["family_id"] for r in rows]
    schedule = {
        "condition": "synthetic-DEV-fixed-diagnostic",
        "fixture_sha256": DEV_HASH,
        "families": scheduled,
        "turns": sum(len(r["steps"]) for r in rows),
        "controls_and_partials": sum(
            step["modality"] in {"control_event", "voice_partial"}
            for row in rows
            for step in row["steps"]
        ),
        "model": MODEL,
        "prompt_revision": VERSION,
        "workers": args.workers,
        "max_calls": args.calls,
        "max_cents": args.cents,
        "max_input_tokens_per_call": MAX_TOKENS,
        "max_output_tokens": MAX_OUTPUT,
        "cents_per_million": [args.input_rate, args.output_rate],
        "uncapped_estimate_cents": math.ceil(
            1.10
            * args.calls
            * (MAX_TOKENS * args.input_rate + max(MAX_OUTPUT.values()) * args.output_rate)
            / 1e6
        ),
        "semantic_gate": "BLOCKED",
        "reason": "Unrated fixed diagnostic only",
    }
    if not args.authorized:
        print(json.dumps(schedule, indent=2))
        return
    settings = Settings()
    if not settings.openai_api_key:
        raise SystemExit("No configured key")
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with args.output.open("x", encoding="utf-8") as log:
        print(json.dumps(schedule), file=log, flush=True)
        provider = Budgeted(
            OpenAIProvider(settings.openai_api_key.get_secret_value()),
            calls=args.calls,
            cents=args.cents,
            input_rate=args.input_rate,
            output_rate=args.output_rate,
        )
        lanes = [
            _Lane(
                provider,
                provider.provider
                if i == 0
                else OpenAIProvider(settings.openai_api_key.get_secret_value()),
            )
            for i in range(args.workers)
        ]

        async def run_family(row, lane):
            lane.calls = []
            entry = {"family": row["family_id"], "scheduled": len(row["steps"])}
            if provider.blocked:
                entry.update(status="BLOCKED", reason="Provider failure or ceiling reached")
            else:
                try:
                    entry["steps"] = await diagnostic(scenario(row), lane, explain=True)
                    entry["status"] = "BLOCKED" if provider.blocked else "UNRATED"
                except Exception as exc:
                    provider.blocked = True
                    entry.update(status="FAIL", reason=type(exc).__name__)
            entry["calls"] = lane.calls
            return entry

        for offset in range(0, len(rows), len(lanes)):
            group = rows[offset : offset + len(lanes)]
            entries = await asyncio.gather(
                *(run_family(row, lanes[i]) for i, row in enumerate(group))
            )
            for entry in entries:
                entry["cumulative_reserved_cents"] = round(args.cents - provider.remaining / 1e6, 6)
                print(json.dumps(entry, ensure_ascii=False), file=log, flush=True)
                print(entry["family"], entry["status"], len(entry["calls"]), "calls", flush=True)
        print("Total reserved cents", round(args.cents - provider.remaining / 1e6, 4))
        if provider.blocked:
            raise SystemExit(1)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    parser.add_argument("--authorized", action="store_true")
    scope = parser.add_mutually_exclusive_group()
    scope.add_argument("--recheck", action="store_true", help="Retest all six flagged DEV cases")
    scope.add_argument("--dev", action="store_true", help="Preschedule all 72 families")
    parser.add_argument("--workers", type=int, choices=(1, 2, 3), default=1)
    parser.add_argument("--calls", type=int, required=True)
    parser.add_argument("--cents", type=int, required=True)
    parser.add_argument(
        "--input-rate", type=int, required=True, help="Cents per million input tokens"
    )
    parser.add_argument(
        "--output-rate", type=int, required=True, help="Cents per million output tokens"
    )
    args = parser.parse_args()
    if (
        args.input_rate < 75
        or args.output_rate < 450
        or not 0 < args.cents <= 250
        or not 0 < args.calls <= (500 if args.dev else 96 if args.recheck else 64)
    ):
        raise SystemExit("Invalid authorized rates or pilot budget")
    asyncio.run(run(args))


if __name__ == "__main__":
    main()
