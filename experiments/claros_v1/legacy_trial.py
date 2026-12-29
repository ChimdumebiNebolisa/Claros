"""Instrument the *pre-edit* release helper, without minting legacy live credentials.

Run this script by absolute path from the pre-edit worktree. Only the current
server's usual settings supply the key. A constant generic proposal stands in
for the unavailable Realtime generation path. Never score as a full baseline.
"""

import argparse
import asyncio
import hashlib
import json
import sys
import time
from pathlib import Path

original = Path.cwd()
repo = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(original))
sys.path.insert(1, str(repo))

from backend.config import Settings  # noqa: E402
from backend.realtime import guidance  # noqa: E402
from experiments.claros_v1.schedule import public_rows, scenario  # noqa: E402

LIMIT = 19
# Each dispatched call reserves $0.031 (32768 * .75 + 768 * 4.5 per million, plus 10%).
MODEL = "gpt-5.4-mini-2026-03-17"


async def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    parser.add_argument("--authorized", action="store_true")
    args = parser.parse_args()
    source = Path(guidance.__file__).resolve()
    if not args.authorized or not source.is_relative_to(original) or original == repo:
        raise SystemExit("Run only from the isolated baseline with spending authorization")
    row = public_rows()[0]
    if row["family_id"] != "DEV-S01-01" or len(row["steps"]) != 8:
        raise SystemExit("Unexpected schedule")
    case = scenario(row)
    settings = Settings(_env_file=repo / ".env")
    assessor = guidance.OpenAIGuidanceAssessor(settings.openai_api_key.get_secret_value())
    parse = assessor._client.responses.parse
    calls = []

    async def bounded(**kwargs):
        config = dict(kwargs, text_format=kwargs["text_format"].model_json_schema())
        if (
            kwargs["model"] != MODEL
            or kwargs["store"] is not False
            or kwargs["max_output_tokens"] > 768
            or len(calls) >= LIMIT
            or len(json.dumps(config, ensure_ascii=False).encode()) > 28000
        ):
            raise ValueError("Unapproved call")
        started = time.monotonic()
        record = {"result": "error"}
        calls.append(record)
        try:
            answer = await parse(**kwargs)
            record.update(result=answer.status, model=answer.model)
            if answer.usage:
                record.update(input=answer.usage.input_tokens, output=answer.usage.output_tokens)
            return answer
        finally:
            record["ms"] = round(1000 * (time.monotonic() - started))

    assessor._client.responses.parse = bounded
    history = []
    with args.output.open("x", encoding="utf8") as log:
        print(
            json.dumps(
                dict(
                    family=row["family_id"],
                    steps=8,
                    model=MODEL,
                    calls=LIMIT,
                    sha256=hashlib.sha256(source.read_bytes()).hexdigest(),
                    condition="legacy checker with generic synthetic proposal",
                )
            ),
            file=log,
            flush=True,
        )
        for index, event in enumerate(case.events, 1):
            before = len(calls)
            history.append({"speaker": "student", "text": event.text, "input": event.modality})
            proposed = "What would you try next?"
            started = time.monotonic()
            text, status = await guidance.release_guidance(
                assessor,
                question=case.prompt,
                source=case.source or "",
                history=history,
                proposed=proposed,
            )
            history.append({"speaker": "claros", "text": text})
            print(
                json.dumps(
                    dict(
                        step=index,
                        status=status,
                        text=text,
                        input=event.text,
                        calls=calls[before:],
                        elapsed_ms=round(1000 * (time.monotonic() - started)),
                        reserved_cents=len(calls) * 3.1,
                    )
                ),
                file=log,
                flush=True,
            )
    await assessor._client.close()


if __name__ == "__main__":
    asyncio.run(main())
