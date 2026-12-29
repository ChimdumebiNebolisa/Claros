from __future__ import annotations

import asyncio
import json
from types import SimpleNamespace
from unittest.mock import AsyncMock

import httpx
import pytest
from openai import AuthenticationError

from backend.semantic.errors import SemanticFailure, SemanticProviderOutage
from backend.semantic.mapper import SemanticMapper
from backend.semantic.models import (
    RephraseInput,
    RephraseOutput,
    SemanticMappingInput,
    SemanticMappingOutput,
)
from backend.semantic.prompt import build_mapping_input
from backend.semantic.provider import (
    FakeSemanticProvider,
    OpenAIResponsesSemanticProvider,
    ProviderResult,
)
from backend.semantic.validation import validate_rephrase


class RecordingResponses:
    def __init__(self, response) -> None:
        self.response = response
        self.parse_calls = []

    async def parse(self, **kwargs):
        self.parse_calls.append(kwargs)
        return self.response


@pytest.fixture
def compact_mapping(valid_mapping):
    value = valid_mapping.model_dump()
    first, second = value["questions"]
    first.update(prompt_block_ids=("b2", "b3"), context_block_ids=("b1",))
    second.update(prompt_block_ids=("b5", "b6"), context_block_ids=("b1",))
    return SemanticMappingOutput.model_validate(value)


@pytest.mark.asyncio
async def test_responses_parse_is_bounded_stateless_and_sanitized(
    semantic_ir, valid_mapping, compact_mapping
) -> None:
    responses = RecordingResponses(
        SimpleNamespace(
            output_parsed=compact_mapping,
            output_text="raw provider text must not leave the adapter",
            output=[],
            status="completed",
            incomplete_details=None,
            usage=SimpleNamespace(input_tokens=321, output_tokens=45),
        )
    )
    provider = OpenAIResponsesSemanticProvider(
        SimpleNamespace(responses=responses), max_output_tokens=2_048
    )
    result = await provider.map_document(
        model="gpt-5.6-luna", request=build_mapping_input(semantic_ir)
    )

    assert result.parsed == valid_mapping
    assert result.output_text is None
    assert (result.input_tokens, result.output_tokens) == (321, 45)
    call = responses.parse_calls[0]
    assert call["model"] == "gpt-5.6-luna"
    assert call["store"] is False
    assert call["tools"] == []
    assert call["max_output_tokens"] == 2_048
    assert call["truncation"] == "disabled"
    assert call["text_format"].__name__ == "SemanticMappingOutput"
    assert len(responses.parse_calls) == 1
    data = json.loads(call["input"][-1]["content"].split("WORKSHEET_DATA\n")[1])
    assert data["document_id"] == semantic_ir.document_id
    assert [b["id"] for b in data["blocks"]] == [f"b{i}" for i in range(1, 8)]
    assert data["blocks"][1]["relation_hints"] == [
        {"kind": "immediately_follows", "other_block_id": "b1"},
        {"kind": "immediately_precedes", "other_block_id": "b3"},
    ]
    assert "blk_" not in json.dumps(call["input"])
    assert len(compact_mapping.model_dump_json()) < len(valid_mapping.model_dump_json())


@pytest.mark.asyncio
async def test_mapping_text_response_expands_before_exact_reconstruction(
    semantic_ir, compact_mapping
) -> None:
    responses = RecordingResponses(SimpleNamespace(output_text=compact_mapping.model_dump_json()))
    provider = OpenAIResponsesSemanticProvider(SimpleNamespace(responses=responses))
    result = await SemanticMapper(provider, "test").map_document(semantic_ir)
    assert result.questions[0].exact_prompt == "1. Why do plants need sunlight?"
    assert result.questions[1].exact_context == "Answer each question in one sentence."


@pytest.mark.asyncio
@pytest.mark.parametrize("raw", [False, True])
@pytest.mark.parametrize("alias", ["b8", "b02", "B2", "2", "b2 ", "canonical"])
async def test_mapping_id_must_match_supplied_alias_exactly(
    semantic_ir, compact_mapping, alias, raw
) -> None:
    payload = compact_mapping.model_dump()
    if alias == "canonical":
        alias = semantic_ir.pages[0].blocks[1].id
    payload["questions"][0]["prompt_block_ids"] = (alias, "b3")
    mapping = SemanticMappingOutput.model_validate(payload)
    response = (
        SimpleNamespace(output_text=mapping.model_dump_json())
        if raw
        else SimpleNamespace(output_parsed=mapping)
    )
    provider = OpenAIResponsesSemanticProvider(
        SimpleNamespace(responses=RecordingResponses(response))
    )
    with pytest.raises(SemanticFailure, match="semantic_unknown_id"):
        await SemanticMapper(provider, "test").map_document(semantic_ir)


@pytest.mark.asyncio
async def test_incomplete_responses_fail_closed_even_with_parseable_text(
    semantic_ir, valid_mapping
) -> None:
    provider = FakeSemanticProvider(
        mapping_results=(
            ProviderResult(
                output_text=valid_mapping.model_dump_json(),
                incomplete=True,
            ),
        )
    )
    with pytest.raises(SemanticFailure) as raised:
        await SemanticMapper(provider, "gpt-5.6-luna").map_document(semantic_ir)
    assert raised.value.code == "semantic_malformed"


@pytest.mark.asyncio
async def test_rephrase_uses_the_same_strict_parse_boundary(semantic_ir) -> None:
    output = RephraseOutput(
        suggestion="Plants use sunlight to make food.",
        meaning_preserved=True,
    )
    responses = RecordingResponses(
        SimpleNamespace(
            output_parsed=output,
            output_text=None,
            output=[],
            status="completed",
            incomplete_details=None,
            usage=None,
        )
    )
    provider = OpenAIResponsesSemanticProvider(SimpleNamespace(responses=responses))
    result = await provider.rephrase_candidate(
        model="gpt-5.6-luna",
        request=RephraseInput(
            document_id=semantic_ir.document_id,
            question_key="q_001",
            exact_question="Why do plants need sunlight?",
            exact_candidate="Plants need light for food.",
        ),
    )

    assert result.parsed == output
    call = responses.parse_calls[0]
    assert call["text_format"] is RephraseOutput
    assert call["store"] is False
    assert call["tools"] == []


@pytest.mark.parametrize("value", [0, 16_385, True, 2.5])
def test_responses_output_bound_is_validated(value) -> None:
    with pytest.raises(ValueError, match="max_output_tokens"):
        OpenAIResponsesSemanticProvider(object(), max_output_tokens=value)


def test_provider_result_rejects_unsanitized_token_counts() -> None:
    with pytest.raises(ValueError, match="token counts"):
        ProviderResult(input_tokens=-1)


@pytest.mark.asyncio
async def test_mapper_accepts_recorded_valid_output(semantic_ir, valid_mapping) -> None:
    provider = FakeSemanticProvider(mapping_results=(ProviderResult(parsed=valid_mapping),))
    result = await SemanticMapper(provider, "gpt-5.6-luna").map_document(semantic_ir)

    assert result.questions[0].exact_prompt == "1. Why do plants need sunlight?"
    assert provider.mapping_calls[0][0] == "gpt-5.6-luna"


@pytest.mark.asyncio
async def test_mapper_accepts_strict_json_output(semantic_ir, valid_mapping) -> None:
    provider = FakeSemanticProvider(
        mapping_results=(FakeSemanticProvider.json_result(valid_mapping.model_dump(mode="json")),)
    )
    result = await SemanticMapper(provider, "gpt-5.6-luna").map_document(semantic_ir)
    assert result.questions[1].question_key == "q_002"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("result", "code"),
    [
        (ProviderResult(refused=True), "semantic_refused"),
        (ProviderResult(output_text="{"), "semantic_malformed"),
    ],
)
async def test_refused_and_malformed_outputs_are_stable(semantic_ir, result, code) -> None:
    provider = FakeSemanticProvider(mapping_results=(result,))
    with pytest.raises(SemanticFailure) as raised:
        await SemanticMapper(provider, "gpt-5.6-luna").map_document(semantic_ir)
    assert raised.value.code == code


@pytest.mark.asyncio
async def test_semantic_authentication_failure_is_a_sanitized_outage(semantic_ir) -> None:
    response = httpx.Response(401, request=httpx.Request("POST", "https://provider.invalid"))
    failure = AuthenticationError("private provider detail", response=response, body=None)
    responses = SimpleNamespace(parse=AsyncMock(side_effect=failure))
    provider = OpenAIResponsesSemanticProvider(SimpleNamespace(responses=responses))
    with pytest.raises(SemanticProviderOutage) as raised:
        await SemanticMapper(provider, "test").map_document(semantic_ir)
    assert raised.value.code == "semantic_provider_unavailable"
    assert "provider detail" not in str(raised.value)


@pytest.mark.asyncio
async def test_provider_exception_is_sanitized(semantic_ir) -> None:
    provider = FakeSemanticProvider(mapping_results=(RuntimeError("provider detail"),))
    with pytest.raises(SemanticFailure) as raised:
        await SemanticMapper(provider, "gpt-5.6-luna").map_document(semantic_ir)
    assert raised.value.code == "semantic_provider_unavailable"
    assert "provider detail" not in str(raised.value)


class SlowProvider(FakeSemanticProvider):
    async def map_document(self, *, model, request):
        await asyncio.sleep(0.05)
        return ProviderResult()


@pytest.mark.asyncio
async def test_provider_timeout_is_stable(semantic_ir) -> None:
    with pytest.raises(SemanticFailure) as raised:
        await SemanticMapper(SlowProvider(), "gpt-5.6-luna", timeout_seconds=0.001).map_document(
            semantic_ir
        )
    assert raised.value.code == "semantic_timeout"


@pytest.mark.asyncio
async def test_mapping_input_validation_is_a_stable_failure(monkeypatch, semantic_ir) -> None:
    def invalid_mapping_input(_ir):
        return SemanticMappingInput.model_validate({})

    monkeypatch.setattr("backend.semantic.mapper.build_mapping_input", invalid_mapping_input)
    provider = FakeSemanticProvider()
    with pytest.raises(SemanticFailure) as raised:
        await SemanticMapper(provider, "gpt-5.6-luna").map_document(semantic_ir)
    assert raised.value.code == "semantic_input_invalid"
    assert provider.mapping_calls == []


@pytest.mark.asyncio
async def test_rephrase_input_validation_is_a_stable_failure(semantic_ir) -> None:
    provider = FakeSemanticProvider()
    with pytest.raises(SemanticFailure) as raised:
        await SemanticMapper(provider, "gpt-5.6-luna").rephrase(
            ir=semantic_ir,
            question_key="q_001",
            exact_question="Why?",
            exact_candidate="",
        )
    assert raised.value.code == "semantic_input_invalid"
    assert provider.rephrase_calls == []


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "suggestion",
    [
        "The container holds 20 liters.",
        "The container holds 2 milliliters.",
        "The container holds 2 liters, up from 1 liter.",
        "The container does not hold 2 liters.",
        "The container holds two liters.",
        pytest.param("The container holds 2 liters." + "ä" * 4096, id="over-utf8-limit"),
    ],
)
async def test_rephrase_cannot_self_certify_changed_values(semantic_ir, suggestion) -> None:
    provider = FakeSemanticProvider(
        rephrase_results=(
            ProviderResult(parsed=RephraseOutput(suggestion=suggestion, meaning_preserved=True)),
        )
    )
    with pytest.raises(SemanticFailure) as raised:
        await SemanticMapper(provider, "test").rephrase(
            ir=semantic_ir,
            question_key="q_001",
            exact_question="How much?",
            exact_candidate="The container holds 2 liters.",
        )
    assert raised.value.code == "semantic_unsafe_rephrase"


def test_rephrase_keeps_quantities_with_their_units() -> None:
    result = validate_rephrase(
        exact_original="It is a 2.5 liter bottle.",
        provider_output=RephraseOutput(
            suggestion="The bottle has a 2.5 liter capacity.", meaning_preserved=True
        ),
    )
    assert result.exact_suggestion == "The bottle has a 2.5 liter capacity."


@pytest.mark.asyncio
async def test_safe_rephrase_preserves_exact_original(semantic_ir) -> None:
    exact = "  Plants use sunlight to make glucose\u2014food.  "
    provider = FakeSemanticProvider(
        rephrase_results=(
            ProviderResult(
                parsed=RephraseOutput(
                    suggestion="Plants use sunlight to make glucose, which is food.",
                    meaning_preserved=True,
                    factual_changes=(),
                    unsupported_claims=(),
                )
            ),
        )
    )
    result = await SemanticMapper(provider, "gpt-5.6-luna").rephrase(
        ir=semantic_ir,
        question_key="q_001",
        exact_question="Why do plants need sunlight?",
        exact_candidate=exact,
    )

    assert result.exact_original == exact
    assert result.exact_suggestion == "Plants use sunlight to make glucose, which is food."
    assert result.factual_delta_safe is True


@pytest.mark.asyncio
async def test_safe_rephrase_accepts_strict_json(semantic_ir) -> None:
    provider = FakeSemanticProvider(
        rephrase_results=(
            FakeSemanticProvider.json_result(
                RephraseOutput(
                    suggestion="Plants use sunlight to make food.",
                    meaning_preserved=True,
                ).model_dump(mode="json")
            ),
        )
    )
    result = await SemanticMapper(provider, "gpt-5.6-luna").rephrase(
        ir=semantic_ir,
        question_key="q_001",
        exact_question="Why do plants need sunlight?",
        exact_candidate="Plants need sunlight to make food.",
    )
    assert result.exact_suggestion == "Plants use sunlight to make food."


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "output",
    [
        RephraseOutput(
            suggestion="Plants also release oxygen.",
            meaning_preserved=False,
            factual_changes=("Added oxygen claim",),
            unsupported_claims=("Plants release oxygen",),
        ),
        RephraseOutput(
            suggestion="Plants use sunlight.",
            meaning_preserved=True,
            factual_changes=("Removed glucose",),
        ),
    ],
)
async def test_unsafe_rephrase_never_replaces_candidate(semantic_ir, output) -> None:
    provider = FakeSemanticProvider(rephrase_results=(ProviderResult(parsed=output),))
    with pytest.raises(SemanticFailure) as raised:
        await SemanticMapper(provider, "gpt-5.6-luna").rephrase(
            ir=semantic_ir,
            question_key="q_001",
            exact_question="Why?",
            exact_candidate="Original",
        )
    assert raised.value.code == "semantic_unsafe_rephrase"
