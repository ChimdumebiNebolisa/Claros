"""Strict public turn contract and private, content-minimized authority records."""

from datetime import datetime
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from backend.tutoring.semantics import Exposure, Policy

MAX_EVENTS = 512
MAX_BYTES = 512 * 1024
MAX_TURN_BYTES = 8192
DEADLINE = 10
Identifier = Annotated[str, Field(pattern=r"^[a-zA-Z0-9_-]{1,96}$")]
Digest = Annotated[str, Field(pattern=r"^[0-9a-f]{64}$")]
Provenance = Literal["learner_provided", "source_derived", "tutor_origin_known", "mixed", "unknown"]


class Record(BaseModel):
    model_config = ConfigDict(strict=True, frozen=True, extra="forbid")


class TutorActivation(Record):
    assignment_version: int = Field(ge=1)
    expected_tutor_revision: int = Field(ge=0)


class TutorCancel(Record):
    assignment_version: int = Field(ge=1)
    context_epoch: Identifier
    turn_id: Identifier | None
    review_token: str | None = Field(default=None, min_length=1, max_length=512)


class TutorSpeech(Record):
    assignment_version: int = Field(ge=1)
    context_epoch: Identifier
    tutor_revision: int = Field(ge=1)
    turn_id: Identifier
    released_text: str = Field(min_length=1, max_length=2000)
    speech_receipt: Digest


class EndSession(Record):
    assignment_version: int = Field(ge=1)
    context_epoch: Identifier
    confirm: Literal[True]

    @field_validator("confirm", mode="before")
    @classmethod
    def explicit(cls, value):
        if value is not True:
            raise ValueError("Explicit confirmation required")
        return value


class StudentEvidence(Record):
    event_id: Identifier
    text: str = Field(min_length=1, max_length=MAX_TURN_BYTES)
    receipt: Digest


class TutorTurn(TutorActivation):
    turn_id: Identifier
    context_epoch: Identifier
    modality: Literal["typed", "voice_final"]
    final_text: str = Field(min_length=1, max_length=MAX_TURN_BYTES)
    explicit_intent: Literal["none", "compose", "help", "rephrase"] = "none"
    uncertain: bool = False
    live_ack: Literal[True] | None = None
    verified_student_history: list[StudentEvidence] = Field(default_factory=list, max_length=511)

    @field_validator("final_text")
    @classmethod
    def text_limit(cls, value: str) -> str:
        if not value.strip() or "\0" in value or len(value.encode()) > MAX_TURN_BYTES:
            raise ValueError("Invalid final text")
        return value

    @model_validator(mode="after")
    def evidence_limit(self) -> "TutorTurn":
        lengths = [len(item.text.encode()) for item in self.verified_student_history]
        if sum(lengths) > 65536 or any(n > MAX_TURN_BYTES for n in lengths):
            raise ValueError("Too much history")
        return self


class TutorState(Record):
    context_epoch: str
    question_id: str | None
    tutor_revision: int
    assignment_version: int
    pending_turn_id: str | None
    latest_turn_id: str | None
    policy: Policy
    generation_available: bool
    voice_available: bool
    history_incomplete: bool


class Event(Record):
    turn_id: Identifier
    event_id: Identifier
    question_id: Identifier
    epoch: Identifier
    sequence: int
    modality: Literal["typed", "voice_final"]
    uncertain: bool
    request_mac: Digest
    receipt: Digest
    deadline: datetime
    status: Literal["reserved", "committed", "canceled", "expired", "exhausted"] = "reserved"
    release_revision: int | None = None
    result_version: int | None = None


class Authority(Record):
    writer_epoch: Literal[1] = 1
    revision: int = Field(default=0, ge=0)
    epoch: str = Field(default="", pattern=r"^[a-zA-Z0-9_-]{0,96}$")
    question_id: Identifier | None = None
    policy: Policy = "active"
    legacy_unknown: bool = False
    ended: bool = False
    events: tuple[Event, ...] = Field(default=(), max_length=MAX_EVENTS)
    exposures: tuple[Exposure, ...] = ()

    @model_validator(mode="after")
    def validate_events(self):
        if len({e.event_id for e in self.events}) != len(self.events) or len(
            {e.turn_id for e in self.events}
        ) != len(self.events):
            raise ValueError("Duplicate authority identifier")
        for i, event in enumerate(self.events, 1):
            committed = event.status == "committed"
            if (
                i != event.sequence
                or event.deadline.tzinfo is None
                or (event.status == "reserved" and event != self.pending)
                or (committed != (event.release_revision is not None))
                or (committed != (event.result_version is not None))
                or (committed and not 0 < event.release_revision <= self.revision)
            ):
                raise ValueError("Inconsistent authority event")
        if self.size() > MAX_BYTES or any(not 1 <= len(e.segments) <= 12 for e in self.exposures):
            raise ValueError("Invalid authority capacity")
        return self

    @property
    def pending(self) -> Event | None:
        if self.events and self.events[-1].status == "reserved":
            return self.events[-1]
        return None

    @property
    def full(self) -> bool:
        # Reserve space for terminal metadata, context rotation and a restrictive policy.
        return len(self.events) >= MAX_EVENTS or self.size() > MAX_BYTES - 2048

    def size(self) -> int:
        return len(self.model_dump_json().encode())
