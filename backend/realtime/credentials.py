"""Short-lived WebRTC credential issuance behind a narrow provider protocol."""

from __future__ import annotations

import hashlib
import json
from collections.abc import Mapping
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any, Literal, Protocol

import httpx
from anyio import fail_after
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from backend.realtime.errors import (
    ProviderRequestError,
    RealtimeError,
    configuration_error,
    credential_expired_error,
    provider_rejected_error,
    provider_response_error,
    provider_timeout_error,
    provider_unavailable_error,
)
from backend.realtime.models import RealtimeSessionContext

CLIENT_SECRET_TTL_SECONDS = 60
DEFAULT_PROVIDER_TIMEOUT_SECONDS = 8.0
WEBRTC_CALLS_URL = "https://api.openai.com/v1/realtime/calls"


class CredentialModel(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, strict=True)


class ExpirationRequest(CredentialModel):
    anchor: Literal["created_at"] = "created_at"
    seconds: int = Field(default=CLIENT_SECRET_TTL_SECONDS, ge=10, le=120)


class TranscriptionRequest(CredentialModel):
    model: Literal["gpt-live-transcribe"] = "gpt-live-transcribe"
    delay: Literal["minimal"] = "minimal"


class NoiseReductionRequest(CredentialModel):
    type: Literal["near_field"] = "near_field"


class AudioInputRequest(CredentialModel):
    transcription: TranscriptionRequest = TranscriptionRequest()
    noise_reduction: NoiseReductionRequest = NoiseReductionRequest()
    turn_detection: None = None


class AudioRequest(CredentialModel):
    input: AudioInputRequest = AudioInputRequest()


class SessionRequest(CredentialModel):
    type: Literal["transcription"] = "transcription"
    audio: AudioRequest = AudioRequest()


class ClientSecretRequest(CredentialModel):
    expires_after: ExpirationRequest = ExpirationRequest()
    session: SessionRequest = SessionRequest()


class EffectiveTranscription(CredentialModel):
    model: Literal["gpt-live-transcribe"]
    delay: Literal["minimal"] | None = None
    prompt: None = None
    language: None = None
    languages: None = None


class EffectiveNoiseReduction(CredentialModel):
    strength: float = Field(default=1.0, ge=1.0, le=1.0)
    type: Literal["near_field"]


class InputFormat(CredentialModel):
    type: Literal["audio/pcm"]
    rate: Literal[24000]


class EffectiveAudioInput(CredentialModel):
    transcription: EffectiveTranscription
    noise_reduction: EffectiveNoiseReduction
    # Missing is different from explicit null. Omission could leave VAD enabled.
    turn_detection: None
    format: InputFormat | None = None


class EffectiveAudio(CredentialModel):
    input: EffectiveAudioInput


class EffectiveSession(CredentialModel):
    id: str = Field(min_length=8, max_length=128, pattern=r"^sess_[A-Za-z0-9_-]+$")
    object: Literal["realtime.transcription_session"]
    type: Literal["transcription"]
    audio: EffectiveAudio
    expires_at: int | None = None
    include: tuple[()] | None = None


class ProviderCredentialResponse(CredentialModel):
    value: str = Field(repr=False, min_length=8, max_length=512, pattern=r"^ek_[A-Za-z0-9_-]+$")
    expires_at: int = Field(ge=1)
    session: EffectiveSession


class RealtimeCredentialProvider(Protocol):
    async def create_client_secret(
        self,
        request: ClientSecretRequest,
        *,
        safety_identifier: str,
        timeout_seconds: float,
    ) -> Mapping[str, Any]: ...


@dataclass(frozen=True, slots=True)
class IssuedRealtimeCredential:
    session_id: str
    client_secret: str = field(repr=False)
    expires_at: datetime
    model: Literal["gpt-live-transcribe"] = "gpt-live-transcribe"
    webrtc_url: str = WEBRTC_CALLS_URL


class RealtimeCredentialIssuer:
    """Issue only a bounded, policy-bound ephemeral key for one authorized context."""

    def __init__(
        self,
        provider: RealtimeCredentialProvider,
        *,
        now: Any | None = None,
        timeout_seconds: float = DEFAULT_PROVIDER_TIMEOUT_SECONDS,
    ) -> None:
        if not 0 < timeout_seconds <= 30:
            raise ValueError("Realtime provider timeout must be between 0 and 30 seconds")
        self._provider = provider
        self._now = now or _utc_now
        self._timeout_seconds = timeout_seconds

    async def exchange_offer(self, credential: IssuedRealtimeCredential, offer: str) -> str:
        """Bind one browser offer to the validated transcription session server-side."""
        try:
            async with httpx.AsyncClient(timeout=self._timeout_seconds) as client:
                response = await client.post(
                    WEBRTC_CALLS_URL,
                    content=offer.encode(),
                    headers={
                        "Authorization": f"Bearer {credential.client_secret}",
                        "Content-Type": "application/sdp",
                    },
                )
        except httpx.TimeoutException:
            raise provider_timeout_error() from None
        except httpx.HTTPError:
            raise provider_unavailable_error() from None
        if not response.is_success:
            raise provider_rejected_error()
        if not response.content.startswith(b"v=0") or len(response.content) > 65536:
            raise provider_response_error()
        return response.text

    async def issue(
        self,
        *,
        context: RealtimeSessionContext | None = None,
        safety_subject: str,
    ) -> IssuedRealtimeCredential:
        request = build_client_secret_request(context)
        safety_identifier = _safety_identifier(safety_subject)
        try:
            with fail_after(self._timeout_seconds):
                raw_response = await self._provider.create_client_secret(
                    request,
                    safety_identifier=safety_identifier,
                    timeout_seconds=self._timeout_seconds,
                )
        except TimeoutError as error:
            raise provider_timeout_error() from error
        except ProviderRequestError as error:
            if error.kind == "timeout":
                raise provider_timeout_error() from error
            if error.kind == "rejected":
                raise provider_rejected_error() from error
            raise provider_unavailable_error() from error
        except RealtimeError:
            raise
        except Exception as error:
            raise provider_unavailable_error() from error

        try:
            canonical_response = json.dumps(
                raw_response,
                ensure_ascii=False,
                allow_nan=False,
                separators=(",", ":"),
                sort_keys=True,
            )
            response = ProviderCredentialResponse.model_validate_json(
                canonical_response,
                strict=True,
            )
        except (TypeError, ValueError, ValidationError):
            raise provider_response_error() from None

        current = _aware_utc(self._now())
        try:
            expires_at = datetime.fromtimestamp(response.expires_at, tz=UTC)
        except (OverflowError, OSError, ValueError):
            raise provider_response_error() from None
        remaining = (expires_at - current).total_seconds()
        if remaining <= 5:
            raise credential_expired_error()
        if remaining > request.expires_after.seconds + 5:
            raise provider_response_error()
        return IssuedRealtimeCredential(
            session_id=response.session.id,
            client_secret=response.value,
            expires_at=expires_at,
        )


def build_client_secret_request(
    context: RealtimeSessionContext | None = None,
) -> ClientSecretRequest:
    """The application holds task context. The transcription endpoint receives none."""
    del context
    return ClientSecretRequest()


def _safety_identifier(subject: str) -> str:
    if not isinstance(subject, str) or not subject or len(subject) > 512:
        raise configuration_error()
    digest = hashlib.sha256(f"claros-realtime\0{subject}".encode()).hexdigest()
    return f"claros_{digest[:57]}"


def _aware_utc(value: datetime) -> datetime:
    if value.tzinfo is None or value.utcoffset() is None:
        raise configuration_error()
    return value.astimezone(UTC)


def _utc_now() -> datetime:
    return datetime.now(UTC)
