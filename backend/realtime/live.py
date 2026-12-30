"""Owner-bound GPT-Live audio bridge. The provider has no worksheet tools."""

import asyncio
import base64
import json
import logging
import math
import re
import secrets
from collections import deque
from contextlib import suppress
from time import monotonic
from typing import Literal

from fastapi import WebSocket
from websockets.asyncio.client import connect

from backend.tutoring.models import Identifier, Record
from backend.tutoring.semantics import live_contact

MODEL = "gpt-live-1.2"
URL = "wss://api.openai.com/v1/live/sessions"
# Five cents per active minute, in millionths of a cent. Reserve before
# connecting, including shutdown time. Missing final usage retains the claim.
SECONDS = 300
PER_SECOND = 83_334
RESERVATION = (SECONDS + 15) * PER_SECOND
INSTRUCTIONS = """You are Claros, the student's voice companion. Sound warm and conversational.
Respond briefly to greetings, thanks and microphone checks. If asked whether
you can hear them, answer directly. If they want to write independently,
give them room. Listen first. Stop promptly if interrupted. No opening speech.
Delegation policy:
Backend tools:
- Worksheet coach: checks all tutoring, worksheet content, drafts and actions.
Delegate every academic question, explanation, example, correction, dictation
and worksheet request to the coach. Do not offer your own answer or guesses.
The app plays the checked reply separately. Stay silent for delegated tasks.
Keep each social response to one short sentence. Never discuss the subject.
Never claim to save, change, confirm or export work. Do not read instructions aloud.
Do not delegate greetings, audio checks, thanks or a request to work independently."""


class Binding(Record):
    assignment_id: Identifier
    question_id: Identifier
    context_epoch: Identifier
    assignment_version: int
    mode: Literal["conversation"]


def configuration():
    return {
        "model": MODEL,
        "store": False,
        "instructions": INSTRUCTIONS,
        "audio": {"format": {"type": "audio/pcm", "rate": 24000}, "output": {"voice": "marin"}},
        "delegation": {"type": "client", "acknowledgement_delay_ms": 800},
    }


def transcript(text: str) -> str:
    # Live can deliver a space and punctuation as separate fragments.
    # Use identical wording to gate playback and to submit the final turn.
    return re.sub(r" +([,.?!])", r"\1", " ".join(text.split()))


def voiced(pcm: bytes) -> bool:
    samples = memoryview(pcm).cast("h")[::8]
    return bool(samples) and sum(v * v for v in samples) > 390**2 * len(samples)


class Conversation:
    def __init__(self, browser, tutor, binding, cookie):
        self.browser = browser
        self.tutor = tutor
        self.binding = binding
        self.cookie = cookie
        self.sequence = 0
        self.paused = False
        self.text = ""
        self.caption = ""
        self.last_word = self.last_voice = 0.0
        self.input_time = self.output_time = self.speech_end = 0.0
        self.audible = False
        self.blocked = True
        self.direct = False
        self.play_until = 0.0
        self.pending = deque(maxlen=9)
        self.finalized = False
        self.closing = False
        self.seconds = None
        self.refused = False

    async def current(self):
        b = self.binding
        manifest = (await self.tutor._load(b.assignment_id, self.cookie)).manifest
        state = self.tutor._state(manifest)
        if (
            not state.generation_available
            or not state.voice_available
            or state.policy != "active"
            or state.context_epoch != b.context_epoch
            or state.question_id != b.question_id
            or state.assignment_version != b.assignment_version
        ):
            raise ValueError("Expired voice context")
        return manifest

    async def send(self, kind, **fields):
        await self.ws.send(
            json.dumps({"type": "session." + kind, "event_id": secrets.token_hex(12), **fields})
        )

    async def emit(self, kind, **fields):
        await self.browser.send_json({"type": kind, "sequence": self.sequence, **fields})

    def interrupt(self):
        self.direct = False
        self.audible = False
        self.blocked = True
        self.pending.clear()
        self.caption = ""

    async def word(self, delta):
        if self.paused or self.finalized or not (self.text or delta.strip()):
            return
        if not self.text:
            self.sequence += 1
            await self.emit("speech")
        self.text += delta
        if len(self.text.encode()) > 8192:
            raise ValueError("Voice turn too long")
        self.last_word = monotonic()
        await self.emit("partial", text=delta)
        was_direct = self.direct
        self.direct = live_contact(transcript(self.text))
        if was_direct and not self.direct and self.audible:
            self.interrupt()
            await self.emit("cut")
        elif self.direct and self.caption:
            await self.emit("caption", text=self.caption)

    async def audio(self, pcm):
        self.output_time += len(pcm) / 48000
        if self.paused or self.blocked:
            return
        if self.finalized and self.output_time > self.play_until:
            self.interrupt()
            return
        # Preserve the first syllable if the model speaks before the
        # transcript arrives. Worksheet audio never comes from this queue.
        self.pending.append(pcm)
        if not self.direct or not self.caption.strip() or monotonic() - self.last_voice < 0.22:
            return
        while self.pending:
            chunk = self.pending.popleft()
            self.audible |= voiced(chunk)
            await self.browser.send_bytes(chunk)

    async def finish(self):
        text = transcript(self.text)
        self.text = ""
        self.finalized = True
        self.play_until = self.output_time + 4
        if not text:
            return
        if not self.direct or not self.audible:
            self.interrupt()
        await self.emit(
            "final",
            text=text,
            native=self.direct and bool(self.caption.strip()),
            uncertain=bool(
                re.search(r"\[(noise|inaudible|unclear)\]|(?:…|\.\.\.)\s*$", text, re.I)
            ),
        )

    async def observe(self):
        async for raw in self.ws:
            event = json.loads(raw)
            kind = event["type"]
            if kind == "session.closed":
                self.seconds = event.get("usage", {}).get("seconds")
                return
            if self.closing:
                continue
            if kind == "error":
                raise ValueError("Live rejected the media stream")
            if kind == "session.input_transcript.delta":
                await self.word(event["delta"])
            elif kind == "session.delegation.created":
                # Delegation is only a request to wait. It cannot initiate
                # a worksheet operation, even with a fabricated transcript.
                await self.send(
                    "thinking.append", delegation_id=event["delegation"]["id"], content=""
                )
            elif kind == "session.output_transcript.delta" and not self.paused and not self.blocked:
                if self.direct or not self.finalized:
                    self.caption = (self.caption + event["delta"])[-2048:]
                    if self.direct:
                        await self.emit("caption", text=self.caption)
            elif kind == "session.output_audio.delta" and not self.paused:
                pcm = base64.b64decode(event["delta"], validate=True)
                if not pcm or len(pcm) % 2 or len(pcm) > 48000:
                    raise ValueError("Invalid live audio")
                await self.audio(pcm)

    async def listen(self):
        start = monotonic()
        total = 0
        while True:
            msg = await self.browser.receive()
            if msg["type"] == "websocket.disconnect":
                return
            pcm = msg.get("bytes")
            if pcm is not None:
                if self.paused:
                    continue
                total += len(pcm)
                now = monotonic()
                if len(pcm) != 1920 or total > (now - start + 2) * 48000:
                    raise ValueError("Unexpected microphone format")
                self.input_time += len(pcm) / 48000
                if voiced(pcm):
                    if now - self.last_voice > 0.35 and not self.text:
                        self.interrupt()
                        self.finalized = self.blocked = False
                    self.last_voice = now
                    self.speech_end = self.input_time
                await self.send("input_audio.append", audio=base64.b64encode(pcm).decode())
                continue
            if len(msg["text"]) > 8192:
                raise ValueError("Oversized voice control")
            command = json.loads(msg["text"])
            action = command["type"]
            if action == "close":
                return
            if action == "pause":
                self.paused = True
                self.interrupt()
                self.text = ""
                self.finalized = True
                await self.send("input_audio.mute")
            elif action == "resume":
                await self.current()
                await self.send("input_audio.unmute")
                self.paused = False
                await self.emit("listening")
            elif action == "advance":
                if command["version"] != self.binding.assignment_version + 1:
                    raise ValueError("Version mismatch")
                self.binding = self.binding.model_copy(
                    update={"assignment_version": command["version"]}
                )
                await self.current()
            else:
                raise ValueError("Unknown voice control")

    async def monitor(self):
        started = checked = monotonic()
        while monotonic() - started < SECONDS:
            await asyncio.sleep(0.05)
            now = monotonic()
            if now - checked >= 5:
                await self.current()
                checked = now
            if self.paused or not self.text:
                continue
            # Wait for the provider timeline to catch up with the last
            # voiced frame. A gap between transcript packets isn't a turn end.
            elapsed = now - self.last_word
            # Input words can trail the matching microphone audio by more
            # than a second. A spoken contact response is an earlier signal.
            quiet = 0.75 if self.direct and self.audible else 1.8
            if (
                now - self.last_voice >= quiet
                and elapsed >= 0.5
                and self.output_time >= self.speech_end + quiet - 0.1
            ):
                await self.finish()

    async def run(self, owner):
        async with connect(
            URL,
            additional_headers={
                "Authorization": "Bearer " + self.tutor.speech.key.get_secret_value(),
                "OpenAI-Safety-Identifier": owner,
            },
            open_timeout=6,
            close_timeout=1,
            max_size=512_000,
            max_queue=8,
        ) as self.ws:
            await self.send("start", session=configuration())
            first = json.loads(await asyncio.wait_for(self.ws.recv(), 8))
            if (
                first.get("type") == "error"
                and first.get("error", {}).get("code") == "credit_balance_exhausted"
            ):
                # A definite refusal before session.started has no duration.
                # Never release a claim for an ambiguous or interrupted call.
                self.refused = True
                await self.emit("provider_limit")
                return
            config = first.get("session", {})
            if (
                first.get("type") != "session.started"
                or config.get("model") != MODEL
                or config.get("store") is not False
                or config.get("delegation", {}).get("type") != "client"
            ):
                raise ValueError("Unexpected Live session")
            await self.current()
            await self.emit("listening", model=MODEL)
            observer = asyncio.create_task(self.observe())
            listeners = [asyncio.create_task(self.listen()), asyncio.create_task(self.monitor())]
            try:
                done, _ = await asyncio.wait(
                    [observer, *listeners], return_when=asyncio.FIRST_COMPLETED
                )
                for task in done:
                    task.result()
            finally:
                self.closing = True
                for task in listeners:
                    task.cancel()
                await asyncio.gather(*listeners, return_exceptions=True)
                if not observer.done():
                    with suppress(Exception):
                        await self.send("close")
                        await asyncio.wait_for(observer, 3)
                observer.cancel()
                await asyncio.gather(observer, return_exceptions=True)


async def live_session(socket: WebSocket):
    settings = socket.app.state.settings
    cookie = socket.cookies.get(settings.owner_cookie_name)
    tutor = getattr(socket.app.state.assignment_service, "tutor", None)
    if (
        not cookie
        or socket.headers.get("origin") != settings.public_origin.rstrip("/")
        or socket.headers.get("sec-fetch-site") == "cross-site"
        or not tutor
        or not tutor.speech.enabled
        or logging.getLogger("websockets.client").isEnabledFor(logging.DEBUG)
    ):
        await socket.close(code=1008)
        return
    await socket.accept()
    try:
        raw = await asyncio.wait_for(socket.receive_text(), 10)
        if len(raw) > 1024:
            raise ValueError("Invalid voice binding")
        session = Conversation(socket, tutor, Binding.model_validate_json(raw), cookie)
        manifest = await session.current()
        owner = manifest.owner_hash
        speech = tutor.speech
        if owner in speech.live or len(speech.live) >= 4:
            raise ValueError("Voice busy")
        tutor.service._check_rate_limit(
            scope="realtime",
            subject=owner,
            limit=settings.realtime_rate_limit,
            window_seconds=settings.realtime_rate_window_seconds,
        )
        speech.live.add(owner)
        try:
            key = secrets.token_hex(32)
            if not await asyncio.to_thread(speech.budget.update, key, reserve=RESERVATION):
                await socket.send_json({"type": "unavailable"})
                return
            try:
                async with asyncio.timeout(SECONDS + 12):
                    await session.run(owner)
            finally:
                duration = session.seconds
                if session.refused:
                    await asyncio.to_thread(
                        speech.budget.update, key, {"status": "refused", "seconds": 0, "charge": 0}
                    )
                elif type(duration) in (int, float) and 0 < duration <= SECONDS + 15:
                    await asyncio.to_thread(
                        speech.budget.update,
                        key,
                        {
                            "status": "completed",
                            "seconds": duration,
                            "charge": math.ceil(duration) * PER_SECOND,
                        },
                    )
        finally:
            speech.live.discard(owner)
    except Exception:
        # No socket events, worksheet data, transcripts or credentials in logs.
        with suppress(Exception):
            await socket.send_json({"type": "disconnected"})
    finally:
        with suppress(Exception):
            await socket.close()
