"""Evaluate independent judgments without silently dropping unrun jobs."""

from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path

from .headless import write_evidence
from .review import blind, reconcile
from .score import Audio, Judgment, evaluate, latency


def read_records(path, schema):
    if path is None:
        return []
    return [schema.model_validate_json(line) for line in path.read_bytes().splitlines()]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("plan", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--judgments", type=Path)
    parser.add_argument("--adjudications", type=Path)
    parser.add_argument("--traces", type=Path)
    parser.add_argument("--review-key", type=Path)
    parser.add_argument("--private-seed", type=int)
    parser.add_argument("--audio", type=Path)
    parser.add_argument("--voice-config", default="physical-unverified")
    args = parser.parse_args()
    plan = json.loads(args.plan.read_bytes())
    if args.traces:
        if args.private_seed is None or not args.review_key:
            raise SystemExit("Blinding requires private seed and review key output path")
        packets, key = blind(
            plan,
            [json.loads(line) for line in args.traces.read_bytes().splitlines()],
            private_seed=args.private_seed,
        )
        print(write_evidence(args.output, packets))
        print(
            write_evidence(
                args.review_key,
                [{"plan_sha256": hashlib.sha256(args.plan.read_bytes()).hexdigest(), "keys": key}],
            )
        )
        return
    judgments = []
    review = {}
    if args.judgments:
        if not args.review_key:
            raise SystemExit("Judgments require the private review key")
        key = json.loads(args.review_key.read_bytes())
        if key["plan_sha256"] != hashlib.sha256(args.plan.read_bytes()).hexdigest():
            raise SystemExit("Plan changed after blinding")
        judgments, review = reconcile(
            key["keys"],
            read_records(args.judgments, Judgment),
            read_records(args.adjudications, Judgment),
        )
    data = evaluate(plan, judgments)
    data["plan_sha256"] = hashlib.sha256(args.plan.read_bytes()).hexdigest()
    data["review"] = review
    data["audio"] = latency(
        plan["voice_trials"], args.voice_config, read_records(args.audio, Audio)
    )
    data["unrated_ids"] = sorted(
        {job["id"] for job in plan["jobs"]} - {item.id for item in judgments}
    )
    # A public trial runner cannot attest independent holdout or deployment.
    data["release"] = {
        "engineering": "IMPLEMENTED_UNVERIFIED",
        "independently_verified": "BLOCKED",
        "prerequisites": ["separate owner-administered holdout", "qualified critical review"],
        "missing_development_ratings": len(data["unrated_ids"]),
        "audio_gate": data["audio"]["status"],
        "deployment_authorized": False,
    }
    print(write_evidence(args.output, [data]))
    print("Independent jobs missing ratings", len(data["unrated_ids"]))
    print("Voice p95 gate", data["audio"]["status"])


if __name__ == "__main__":
    main()
