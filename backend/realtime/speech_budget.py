"""Speech-only cumulative ceiling. Persist charges, never scripts, audio or user IDs."""

import json

from backend.storage.base import ObjectStore
from backend.storage.errors import GenerationConflict, ObjectAlreadyExists, ObjectNotFound

KEY = "billing/speech.json"
MAX_OUTPUT = 1536
# Millionths of a US cent. Reserve the full model context at uncached text
# rates and all output at the audio rate, plus 10%. No audio input is allowed.
RESERVE = (128_000 * 60 + MAX_OUTPUT * 2000) * 11 // 10


def settle(entry: dict, usage: dict) -> None:
    inputs = usage["input_tokens"]
    outputs = usage["output_tokens"]
    details = usage["output_token_details"]
    audio = details["audio_tokens"]
    text = details["text_tokens"]
    if (
        any(type(n) is not int or n < 0 for n in (inputs, outputs, audio, text))
        or not 0 < inputs <= 128_000
        or not 0 < audio + text <= outputs <= MAX_OUTPUT
        or usage["input_token_details"]["audio_tokens"] != 0
    ):
        raise ValueError("Unexpected speech usage")
    entry.update(
        input_tokens=inputs,
        output_tokens=outputs,
        audio_tokens=audio,
        text_tokens=text,
        # Ignore possible cache discounts and price any unclassified output as audio.
        estimate=inputs * 60 + text * 240 + (outputs - text) * 2000,
        charge=(inputs * 60 + outputs * 2000) * 11 // 10,
    )


class SpeechBudget:
    def __init__(self, store: ObjectStore, cents: int):
        self.store = store
        self.limit = cents * 1_000_000

    def update(self, key: str, result: dict | None = None) -> bool:
        # The same atomic write reserves the maximum and claims this event.
        # Retain an unresolved claim in full across disconnects and restarts.
        for _ in range(4):
            try:
                stored = self.store.read(KEY)
                entries = json.loads(stored.data)
            except ObjectNotFound:
                stored, entries = None, {}
            if result is None:
                if key in entries or len(entries) >= 4096:
                    return False
                if sum(e["charge"] for e in entries.values()) + RESERVE > self.limit:
                    return False
                entries[key] = {"charge": RESERVE, "status": "reserved"}
            else:
                if entries[key]["status"] != "reserved":
                    return False
                entries[key].update(result)
            data = json.dumps(entries, separators=(",", ":")).encode()
            try:
                if stored:
                    self.store.compare_and_swap(
                        KEY, stored.metadata.generation, data, content_type="application/json"
                    )
                else:
                    self.store.create(KEY, data, content_type="application/json")
                return True
            except (GenerationConflict, ObjectAlreadyExists):
                continue
        return False
