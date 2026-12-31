"""Narrow structured-response interface. Implementations do not authorize actions."""

import json
import logging
from contextvars import ContextVar
from threading import BoundedSemaphore
from typing import Protocol

from openai import APITimeoutError, AsyncOpenAI, OpenAIError, RateLimitError
from pydantic import BaseModel

MODEL = "gpt-6-luna"
# Per HTTP request, propagated to the child decision task. Never log evidence.
usage: ContextVar[list[str] | None] = ContextVar("tutor_usage", default=None)
MAX_TOKENS = 32_768
MAX_OUTPUT = {"planner": 1536, "assessor": 1280, "supervisor": 256}
_IN_FLIGHT = BoundedSemaphore(4)


def encode(value: object) -> str:
    return json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":"))


def strict_output(raw: str, schema: type[BaseModel]) -> BaseModel:
    def distinct(pairs):
        fields = dict(pairs)
        if len(fields) != len(pairs):
            raise ValueError("Duplicate field")
        return fields

    def reject(value):
        raise ValueError("Non-finite JSON")

    if not isinstance(raw, str) or len(raw.encode()) > 16_384:
        raise ValueError("Invalid model response size")
    data = json.loads(raw, object_pairs_hook=distinct, parse_constant=reject)
    return schema.model_validate_json(encode(data).encode(), strict=True)


def _strict_schema(schema: dict) -> dict:
    # Pydantic defaults are convenient for trusted constructors only. On the wire
    # every property (including each segment's discriminant) must be required.
    for value in schema.values():
        if isinstance(value, dict):
            _strict_schema(value)
        elif isinstance(value, list):
            for child in value:
                if isinstance(child, dict):
                    _strict_schema(child)
    schema.pop("default", None)
    if "properties" in schema:
        schema["required"] = list(schema["properties"])
    if "const" in schema:
        schema["enum"] = [schema.pop("const")]
    return schema


def request_for(
    stage: str,
    schema: type[BaseModel],
    instructions: str,
    data: dict,
    *,
    voice_turn: bool = False,
) -> dict:
    wire = _strict_schema(schema.model_json_schema())
    if stage != "supervisor" and "active_question_id" in data:
        # Both readers see the complete worksheet. Constrain decoding so a
        # miscopied opaque ID cannot waste the one repair or veto a good reply.
        refs = wire["properties"]["target_refs"]
        allowed = ["@"] + [
            task["question_id"]
            for task in data["evidence"]["questions"]
            if task["question_id"] != data["active_question_id"]
        ]
        refs["items"]["enum"] = allowed
        refs["maxItems"] = min(refs["maxItems"], len(allowed))
        if stage == "assessor":
            # Show the proposed scope in the same vocabulary the reviewer can
            # return. The full question IDs stay in the independent evidence.
            data = {
                **data,
                "target_refs": [
                    "@" if ref == data["active_question_id"] else ref for ref in data["target_refs"]
                ],
            }
        instructions += (
            '\nIn target_refs always include "@" once. Use only ["@"] for an unrelated '
            "illustration. Include other IDs only when the operation affects their tasks. "
            "Check every worksheet task regardless of which IDs you return."
        )
    request = {
        "model": MODEL,
        "service_tier": "fast" if voice_turn else "default",
        "instructions": instructions,
        "input": encode(data),
        "text": {
            "format": {
                "type": "json_schema",
                "name": schema.__name__,
                "schema": wire,
                "strict": True,
            },
        },
        "reasoning": {"effort": "none" if stage == "planner" else "low"},
        "max_output_tokens": MAX_OUTPUT[stage],
        "store": False,
        "truncation": "disabled",
    }
    # One token per UTF-8 byte is a conservative bound for byte-pair encoding.
    # Reserve additional service framing space. Never trim instructions or evidence.
    if len(encode(request).encode()) + 2048 + MAX_OUTPUT[stage] > MAX_TOKENS:
        raise OverflowError("Complete request exceeds tutoring budget")
    return request


class Provider(Protocol):
    async def complete(self, *, stage: str, request: dict, timeout: float) -> str: ...


class IncompleteReply(ValueError):
    """The provider answered but did not supply one usable completed message."""


class TutorLimit(ValueError):
    """An immediate retry cannot restore access to the tutor."""


class TutorBusy(ValueError):
    """The provider is throttling new requests."""


def spending_limit(code: object) -> bool:
    return code in (
        "api_key_spend_limit_exceeded",
        "project_spend_limit_exceeded",
        "organization_spend_limit_exceeded",
        "organization_usage_limit_exceeded",
        "credit_balance_exhausted",
        "insufficient_quota",
    )


class OpenAIProvider:
    def __init__(self, api_key: str) -> None:
        self._client = AsyncOpenAI(
            api_key=api_key, base_url="https://api.openai.com/v1", max_retries=0, timeout=10
        )
        # Resolve the SDK's lazy resource imports at service startup, before a turn deadline.
        _ = self._client.responses
        self.last_usage: tuple[int, int] | None = None
        self.last_service_tier: str | None = None

    async def complete(self, *, stage: str, request: dict, timeout: float) -> str:
        self.last_usage = None
        self.last_service_tier = None
        # The SDK's debug request options can contain learner evidence.
        if logging.getLogger("openai._base_client").isEnabledFor(logging.DEBUG):
            raise ValueError("Verbose provider diagnostics are incompatible with tutoring")
        if not _IN_FLIGHT.acquire(blocking=False):
            raise TimeoutError("Tutor service at capacity")
        try:
            result = await self._client.responses.create(**request, timeout=timeout)
        except APITimeoutError:
            raise TimeoutError("Tutor deadline exceeded") from None
        except RateLimitError as exc:
            if spending_limit(exc.code):
                raise TutorLimit from None
            raise TutorBusy from None
        except OpenAIError:
            raise ValueError("Tutor service unavailable") from None
        finally:
            _IN_FLIGHT.release()
        if result.usage is not None:
            self.last_usage = (result.usage.input_tokens, result.usage.output_tokens)
        # A Fast request can be served at standard speed and price. Never
        # opt a typed turn into the premium tier or retry a downgraded turn.
        if result.model != MODEL or result.service_tier not in {"default", request["service_tier"]}:
            raise ValueError("Unexpected model or service tier")
        self.last_service_tier = result.service_tier
        meter = usage.get()
        if meter is not None and result.usage is not None:
            u = result.usage
            cached = getattr(u.input_tokens_details, "cached_tokens", 0) or 0
            meter.append(
                f"{stage} {result.model} {result.service_tier} "
                f"{u.input_tokens} {cached} {u.output_tokens}"
            )
        if result.status != "completed" or result.error is not None:
            raise IncompleteReply("Incomplete model response")
        messages = [part for part in result.output if part.type != "reasoning"]
        if len(messages) != 1 or messages[0].type != "message":
            raise IncompleteReply("Unexpected model response")
        message = messages[0]
        if (
            message.role != "assistant"
            or message.status != "completed"
            or len(message.content) != 1
            or message.content[0].type != "output_text"
        ):
            raise IncompleteReply("No single completed text")
        return message.content[0].text
