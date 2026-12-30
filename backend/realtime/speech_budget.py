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
        self._hint: tuple[int, bytes] | None = None

    def update(self, key: str, result: dict | None = None, *, reserve: int = RESERVE) -> bool:
        # The same atomic write reserves the maximum and claims this event.
        # Retain an unresolved claim in full across disconnects and restarts.
        # A prior write can seed the next CAS, never authorize or deny it.
        # Keep bytes and generation together across concurrent settlements.
        hint = self._hint
        conflicts = 0
        while conflicts < 4:
            if hint is not None:
                generation, snapshot = hint
                entries = json.loads(snapshot)
            else:
                try:
                    stored = self.store.read(KEY)
                    generation = stored.metadata.generation
                    entries = json.loads(stored.data)
                except ObjectNotFound:
                    generation, entries = None, {}
            if result is None:
                allowed = (
                    key not in entries
                    and len(entries) < 4096
                    and sum(e["charge"] for e in entries.values()) + reserve <= self.limit
                )
            else:
                allowed = key in entries and entries[key]["status"] == "reserved"
            if not allowed:
                if hint is None:
                    return False
                hint = None
                continue
            if result is None:
                entries[key] = {"charge": reserve, "status": "reserved"}
            else:
                entries[key].update(result)
            data = json.dumps(entries, separators=(",", ":")).encode()
            try:
                if generation is not None:
                    saved = self.store.compare_and_swap(
                        KEY, generation, data, content_type="application/json"
                    )
                else:
                    saved = self.store.create(KEY, data, content_type="application/json")
                self._hint = (saved.generation, data)
                return True
            except (GenerationConflict, ObjectAlreadyExists):
                hint = None
                conflicts += 1
        return False
