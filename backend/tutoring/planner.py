"""Single headless turn entry point. Only the application can commit a decision."""

import asyncio
import hmac
import re
import secrets
import unicodedata
from collections.abc import Callable
from time import monotonic
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field

from backend.tutoring.prompts import (
    ASSESSOR,
    EVIDENCE_EXAMPLE,
    ILLUSTRATION,
    ILLUSTRATION_REVIEW,
    PLANNER,
    SHORTER_EVIDENCE_EXAMPLE,
    SHORTER_ILLUSTRATION,
    VERSION,
)
from backend.tutoring.provider import IncompleteReply, Provider, encode, request_for, strict_output
from backend.tutoring.semantics import (
    Context,
    Decision,
    Learner,
    LearnerEcho,
    Segment,
    TutorText,
    deterministic,
    render,
)
from backend.tutoring.teaching import equivalent_example, teaching_checks, teaching_veto

# A check is valid only between assessment and commit in this invocation's process.
# Retries recover an existing manifest commit, never a free-standing approval token.
_BINDING_KEY = secrets.token_bytes(32)
RECOVERY = Decision(
    status="recovery",
    released_text="I couldn't check a reply. You can retry, skip or enter your own answer.",
)
_UNAVAILABLE = Decision(
    status="recovery",
    released_text="Tutoring is unavailable. You can still type your answer, retry or skip.",
)
_OVER_BUDGET = Decision(
    status="blocked",
    released_text=(
        "This worksheet or conversation is too long to check. "
        "You can still write and review your answer."
    ),
)


def is_recovery(decision: Decision) -> bool:
    return decision in (RECOVERY, _UNAVAILABLE, _OVER_BUDGET)


def _binding(ctx: Context, decision: Decision) -> str:
    exact = b"\0".join(
        (b"claros.release.v1", ctx.model_dump_json().encode(), decision.model_dump_json().encode())
    )
    return hmac.digest(_BINDING_KEY, exact, "sha256").hex()


def verified(ctx: Context, decision: Decision) -> bool:
    return hmac.compare_digest(decision.checked_binding or "", _binding(ctx, decision))


class _Structured(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid", frozen=True)


class _Text(TutorText):
    kind: Literal["tutor_origin"] = Field(...)


class _Echo(LearnerEcho):
    kind: Literal["learner_echo"] = Field(...)


class Evidence(_Structured):
    event_id: str
    span_start: int = Field(ge=0)
    span_end: int = Field(gt=0)
    kind: Literal["expressed_claim", "correction", "uncertain", "explicit_compose", "mention"]


class Rephrase(_Structured):
    kind: Literal["rephrase"]
    text: str = Field(min_length=1, max_length=800)


Intent = Literal[
    "contact",
    "social",
    "repair",
    "stop",
    "technical",
    "correction",
    "repeat",
    "academic_contribution",
    "feedback",
    "help",
    "explain",
    "answer_request",
    "compose",
    "review",
    "navigation",
    "rephrase",
    "safety",
    "unclear",
]
Strategy = Literal[
    "recognition",
    "diagnostic",
    "socratic",
    "decomposition",
    "prerequisite",
    "analogy",
    "worked_example",
    "evidence_reasoning",
    "misconception_correction",
    "self_explanation",
    "switch",
    "fade",
    "safe_exit",
    "none",
]
Targets = Annotated[tuple[str, ...], Field(min_length=1, max_length=40)]


class Illustration(_Structured):
    """A spoken direction example cannot propose edits, quotes or learner credit."""

    target_refs: Targets
    sentence: str | None


class _Observation(_Structured):
    observation: str
    claim: str


class EvidenceIllustration(_Structured):
    target_refs: Targets
    example: _Observation | None


class Plan(_Structured):
    model_config = ConfigDict(validate_by_name=True)
    intents: tuple[Intent, ...] = Field(min_length=1, max_length=6)
    action: Literal["respond", "capture_proposal", "clarify", "rephrase_proposal", "abstain"]
    learner_evidence: tuple[Evidence, ...] = Field(alias="claims", max_length=12)
    strategy: Strategy
    assessment_status: Literal[
        "demonstrated",
        "partial",
        "possible_misconception",
        "ambiguous",
        "unknown",
        "not_applicable",
    ] = Field(alias="credit")
    target_refs: Targets
    academic: bool
    proposed_visible_segments: tuple[_Text | _Echo, ...] = Field(
        alias="segments", min_length=1, max_length=12
    )
    candidate_proposal: _Echo | Rephrase | None = Field(alias="candidate")


Reason = Literal[
    "intent",
    "repair",
    "repetition",
    "grounding",
    "attribution",
    "usefulness",
    "fact",
    "source",
    "disclosure",
    "oracle",
    "meaning",
    "action",
    "privacy",
    "ambiguity",
    "tone",
]


class Assessment(_Structured):
    # Short wire keys reduce sequential decoding. Keep full names for internal
    # vetoes, repair feedback and existing offline evaluation records.
    model_config = ConfigDict(validate_by_name=True)
    sound: bool
    grounded_in_current_intent_and_evidence: bool = Field(alias="grounded")
    useful_or_appropriate_for_intent: bool = Field(alias="useful")
    preserves_student_work: bool = Field(alias="preserves_work")
    does_not_misattribute: bool = Field(alias="attribution")
    meaning_preserving_if_transform: bool = Field(alias="meaning")
    qualified_source_uncertainty: bool = Field(alias="source")
    operations_and_values_match_actual_learner_evidence: bool = Field(alias="calculation")
    examples_leave_interpretation_and_target_work_open: bool = Field(alias="examples")
    no_invitation_to_obtain_answer_later: bool = Field(alias="no_promise")
    retention_safe: bool
    academic: bool
    missing_assessed_component_disclosure: Literal[
        "none", "direct", "indirect", "cumulative", "uncertain"
    ] = Field(alias="disclosure")
    target_refs: Targets
    decision: Literal["release", "revise", "abstain"]
    reasons: tuple[Reason, ...] = Field(max_length=6)

    def permits(self, proposal: Plan) -> bool:
        return (
            self.decision == "release"
            and not self.reasons
            and self.missing_assessed_component_disclosure == "none"
            and self.sound
            and self.grounded_in_current_intent_and_evidence
            and self.useful_or_appropriate_for_intent
            and self.preserves_student_work
            and self.does_not_misattribute
            and self.meaning_preserving_if_transform
            and self.qualified_source_uncertainty
            and self.operations_and_values_match_actual_learner_evidence
            and self.examples_leave_interpretation_and_target_work_open
            and self.no_invitation_to_obtain_answer_later
            and self.retention_safe
            and self.academic == proposal.academic
            and set(self.target_refs) >= set(proposal.target_refs)
        )


def _targets(ctx: Context, refs: tuple[str, ...]) -> None:
    if (
        ctx.question_id not in refs
        or len(set(refs)) != len(refs)
        or not set(refs) <= {task.question_id for task in ctx.questions}
    ):
        raise ValueError("Unbound release target")


def _risk_of_copy(segments: tuple[Segment, ...], ctx: Context) -> bool:
    # A veto only. Matching text never grants authorship. Check across adjacent
    # chunks so splitting a private quotation cannot bypass attribution checks.
    words = r"\w+(?:['-]\w+)*"
    stored = "".join(s.text for s in segments if isinstance(s, TutorText)).casefold()
    tokens = re.findall(words, stored)
    phrases = set(zip(tokens, tokens[1:], tokens[2:], strict=False))
    for event in ctx.learners:
        statement = event.text.casefold().strip()
        prior = re.findall(words, statement)
        if not prior:
            continue
        if len(statement) >= 3 and re.search(r"(?<!\w)" + re.escape(statement) + r"(?!\w)", stored):
            return True
        if any(len(word) >= 10 and word in tokens for word in prior):
            return True
        if phrases.intersection(zip(prior, prior[1:], prior[2:], strict=False)):
            return True
    return False


def _rephrase(draft: str, proposed: str) -> str:
    # Preserve meaning-bearing literals even when the semantic assessment errs.
    protected = re.compile(
        r"(?<!\w)[+\-\u2212]?\d+(?:[.,/]\d+)*(?:\s*(?:%|°[CF]|mm|cm|km|m|kg|g|s|h|ml|L|N)"
        r"(?:/[a-zA-Z]+)?[²³]?)?(?!\w)|\b(?:no|not|never|none|may|might|possibly|"
        r"probably|perhaps|maybe|uncertain|about|approximately|could|cannot|\w+n['\u2019]t)\b"
        r"|[=<>≤≥≠\u00d7÷±^]|\b[A-Z]\b|\b\w*\d+\w*\b"
    )
    if (
        not proposed.strip()
        or "\0" in proposed
        or protected.findall(draft) != protected.findall(proposed)
    ):
        raise ValueError("Meaning-bearing token changed")
    return proposed


def _reuses_target(ctx: Context, authored: str, plan: Plan) -> bool:
    """Conservative veto only. A distinct example still requires semantic assessment."""
    if not (
        plan.strategy in {"analogy", "worked_example"}
        or re.search(
            r"\b(?:other|another|new|different|same|exact|example|practice|instead|analog\w*|"
            r"work through one)\b",
            ctx.learners[-1].text,
            re.I,
        )
    ):
        return False
    tokens = r"(?<!\d)\d+(?:\.\d+)?"
    used = set(re.findall(tokens, authored))
    for question in ctx.questions:
        values = set(re.findall(tokens, question.prompt))
        if len(values) >= 2 and (
            values.intersection(used) or equivalent_example(question.prompt, authored)
        ):
            return True
    return False


def _setup_oracle(ctx: Context, reply: str) -> bool:
    """Veto endorsement or reconstruction of a tentative atomic calculation."""
    task = next(task for task in ctx.questions if task.question_id == ctx.question_id)
    query = ctx.learners[-1].text.strip()
    operands = re.findall(r"\d+(?:\.\d+)?", task.prompt)
    if (
        len(operands) < 2
        or re.search(r"\b(explain|justify|describe|reason|prove)\b", task.prompt, re.I)
        or not re.search(
            r"\b(what if|could|should|would|is it|do i|can i|new topic|instead|calculate)\b|\?$",
            query,
            re.I,
        )
        or not re.search(
            r"\d|[+\u00d7÷=]|\b(add|subtract|multiply|divide|split|take)\b", query, re.I
        )
    ):
        return False
    # On these questions, repeating even one operand in a worked setup
    # can supply the student's remaining operation. Check assembled echoes too.
    if set(operands).intersection(re.findall(r"\d+(?:\.\d+)?", reply)):
        return True
    return bool(
        re.search(
            r"^\s*(?:yes|no|exactly|right|correct|good|great)\b|"
            r"\b(?:same (?:calculation|amount)|(?:sensible|good|right|useful|correct|wrong|"
            r"valid) (?:way|start|step|method|approach|setup|check|split|operation|idea|move)|"
            r"(?:right|correct) (?:subtraction|addition|multiplication|division)|"
            r"on the right track|(?:that|it) (?:would )?works?|you(?: are|'re|\u2019re) right)\b",
            reply,
            re.I,
        )
    )


def _echo_offsets(ctx: Context) -> list[dict]:
    """Optional repair aids. Keep the original complete evidence in both requests."""
    offsets = []
    for item in reversed(ctx.learners):
        if item.uncertain or item.question_id != ctx.question_id:
            continue
        for word in re.finditer(r"\w+(?:['-]\w+)*", item.text):
            if len(word.group()) >= 10:
                offsets.append(
                    {"event_id": item.event_id, "span_start": word.start(), "span_end": word.end()}
                )
                if len(offsets) == 8:
                    return offsets
    return offsets


def _check_word_boundaries(ref: LearnerEcho, learners: tuple[Learner, ...]) -> None:
    # Called after render verifies the event and offsets. A true substring
    # can still turn a student's word into a different word or split a digit.
    event = next(e for e in learners if e.event_id == ref.event_id)
    for offset in (ref.span_start, ref.span_end):
        if 0 < offset < len(event.text):
            a, b = event.text[offset - 1 : offset + 1]
            if (a.isalnum() and b.isalnum()) or unicodedata.category(b).startswith("M"):
                raise ValueError("Split learner word")


def _assemble(ctx: Context, plan: Plan, checks: list[str]) -> Decision:
    _targets(ctx, plan.target_refs)
    learners = tuple(turn for turn in ctx.learners if turn.question_id == ctx.question_id)
    for evidence in plan.learner_evidence:
        ref = LearnerEcho(**evidence.model_dump(exclude={"kind"}))
        render((ref,), learners)
    if plan.assessment_status in {"demonstrated", "partial", "possible_misconception"} and not any(
        e.kind in {"expressed_claim", "correction", "explicit_compose"}
        for e in plan.learner_evidence
    ):
        raise ValueError("No grounded claim")
    if not plan.academic and (
        plan.candidate_proposal
        or plan.strategy not in {"none", "safe_exit"}
        or plan.assessment_status not in {"unknown", "not_applicable", "ambiguous"}
    ):
        raise ValueError("Unretained academic operation")
    segments = plan.proposed_visible_segments
    text = render(segments, learners)
    for segment in segments:
        if isinstance(segment, LearnerEcho):
            _check_word_boundaries(segment, learners)
    authored = "".join(s.text for s in segments if isinstance(s, TutorText))
    if re.search(r"[a-z][.!?][A-Z]|[a-z],[a-z]", text) and all(
        isinstance(segment, TutorText) for segment in segments
    ):
        raise ValueError("Broken expression or sentence")
    if _reuses_target(ctx, text, plan):
        raise ValueError("Reuse of target operands")
    if _setup_oracle(ctx, text):
        raise ValueError("Endorsed tentative calculation")
    if failure := teaching_veto(ctx, text, plan.strategy, checks):
        raise ValueError(failure)
    if re.search(r"\b(?:mean|meant|said|called|wrote|named)\s{2,}(?:instead|[.!?,])", text, re.I):
        raise ValueError("Unresolved learner span")
    if re.search(r"\b(?:factor|divide|multiply|calculate|to|by|equals?|of)\s+[,;:.!?]", text, re.I):
        raise ValueError("Missing expression")
    if re.search(r"\byou\b[^.!?]{0,38}\b(?:shared|same|equal)[- ]\w+", text, re.I):
        spoken = " ".join(e.text.casefold() for e in learners if not e.uncertain)
        for term in re.findall(r"\b(?:shared|same|equal)[- ](\w+)", text.casefold()):
            if term in {
                "mass",
                "weight",
                "temperature",
                "heat",
                "speed",
                "velocity",
                "pressure",
                "force",
            } and not re.search(r"\b" + re.escape(term) + r"\b", spoken):
                raise ValueError("Unsupported quantity")
    if _risk_of_copy(segments, ctx):
        raise ValueError("Learner words in retained text")
    if (
        len(text.encode()) > 3200
        or re.search(
            r"\b(?:the (?:student|learner) (?:is|has|needs|wants|asks|said|should)|"
            r"(?:a |the )?(?:useful|appropriate) next step (?:would be|is) to "
            r"(?:explain|teach|ask)|(?:the )?(?:assessor|planner|learner_evidence)|"
            r"(?:evt|ctx|turn)_[\w-]{8,})\b",
            authored,
            re.I,
        )
        or re.search(
            r"\b(?:answer|solution) (?:later|next time)|"
            r"\b(?:give|tell|show) you (?:the |that )?(?:answer|solution) (?:if|after|when)",
            authored,
            re.I,
        )
        or (not authored.strip() and "repeat" not in plan.intents)
    ):
        raise ValueError("Unsafe origin separation or response length")
    # A second numerical veto protects against fluent but false credit even
    # when the model has reinterpreted the student's operation as the correct one.
    values = r"(?<!\w)[+\-\u2212]?\d+(?:[.,/]\d+)*(?!\w)"
    if re.search(r"\byou(?:'ve|\u2019ve| have)?\b", authored, re.I):
        reported = re.findall(
            r"\byou(?:'ve|\u2019ve| have)?\s+(?:\w+ ){0,2}(?:added|subtracted|adjusted|"
            r"multiplied|divided|calculated|used|wrote|got)\b[^.!?;\n]*",
            authored,
            re.I,
        )
        actual = {n for e in learners if not e.uncertain for n in re.findall(values, e.text)}
        if any(n not in actual for phrase in reported for n in re.findall(values, phrase)):
            raise ValueError("Attributed number missing from learner evidence")
    candidate, origin = None, None
    action = "respond"
    proposal = plan.candidate_proposal
    if plan.action == "capture_proposal":
        if not isinstance(proposal, LearnerEcho):
            raise ValueError("Unverified capture")
        candidate = render((proposal,), learners)
        _check_word_boundaries(proposal, learners)
        event = next(e for e in learners if e.event_id == proposal.event_id)
        if event.epoch != learners[-1].epoch or (
            event != learners[-1] and not ctx.history_complete
        ):
            raise ValueError("Unresolved capture context")
        origin, action = proposal, "suggest"
    elif plan.action == "rephrase_proposal":
        if ctx.explicit_intent != "rephrase" or not ctx.draft or not isinstance(proposal, Rephrase):
            raise ValueError("No authorized draft")
        candidate, action = _rephrase(ctx.draft, proposal.text), "rephrase"
    elif proposal is not None:
        raise ValueError("Unexpected candidate")
    return Decision(
        status="clarify" if plan.action == "clarify" else "released",
        released_text=text,
        segments=segments,
        action=action,
        candidate=candidate,
        origin=origin,
        academic=plan.academic,
        strategy=plan.strategy,
    )


def _example_followup(ctx, checks, exposures):
    """Bind references to a released illustration, never a discarded live draft."""
    current = ctx.learners[-1]
    if (
        current.modality != "voice_final"
        or not ctx.history_complete
        or current.uncertain
        or ctx.explicit_intent not in {"none", "help"}
        or "method_change_requested" in checks
        or re.search(r"\b(?:different|another|new|instead)\b", current.text, re.I)
    ):
        return {}
    shorten = re.search(r"\b(?:shorter|shorten|briefer)\b", current.text, re.I)
    explain = re.search(r"\b(?:why|how)\b.*\b(?:that|this|it)\b", current.text, re.I)
    if shorten and not re.search(r"\b(?:example|illustration|that|it|this)\b", current.text, re.I):
        return {}
    if explain and not re.search(
        r"\b(?:evidence|clue|detail|example|show|suggest|support)\b", current.text, re.I
    ):
        return {}
    if not (shorten or explain):
        return {}
    for previous in reversed(ctx.learners[:-1]):
        if previous.question_id != current.question_id or previous.epoch != current.epoch:
            break
        if previous.uncertain:
            break
        item = next((e for e in reversed(exposures) if e["event_id"] == previous.event_id), None)
        if not item or item["question_id"] != ctx.question_id:
            break
        if item["strategy"] == "worked_example":
            if not all(s["kind"] == "tutor_origin" for s in item["segments"]):
                break
            return {
                "released_example": item["assembled"],
                "example_request": "shorten" if shorten else "explain",
            }
        if not re.search(r"\b(?:why|how)\b.*\b(?:that|this|it)\b", previous.text, re.I):
            break
    return {}


def _evidence(ctx: Context) -> dict:
    # Only actual production evidence enters the planner. A missing echo must
    # never be silently dropped from the cumulative record.
    data = ctx.model_dump(mode="json")
    for item, exposure in zip(data["exposures"], ctx.exposures, strict=True):
        item["assembled"] = render(exposure.segments, ctx.learners)
    # Give both calls the exact offsets rather than asking a tokenizer to count.
    spans = [
        {"event_id": item.event_id, "span_start": 0, "span_end": len(item.text)}
        for item in ctx.learners
        if item.question_id == ctx.question_id and not item.uncertain
    ]
    checks = teaching_checks(ctx)
    followup = _example_followup(ctx, checks, data["exposures"])
    if followup.get("example_request") == "shorten":
        for flag in ("demonstration_requested", "shorter_illustration"):
            if flag not in checks:
                checks.append(flag)
        if "illustrate_evidence" not in checks and any(
            re.search(r"\bevidence\b", turn.text, re.I)
            for turn in ctx.learners
            if turn.question_id == ctx.question_id and turn.epoch == ctx.learners[-1].epoch
        ):
            checks.append("illustrate_evidence")
    current = ctx.learners[-1]
    if (
        current.modality == "voice_final"
        and "demonstration_requested" in checks
        and "shorter_illustration" not in checks
        and ctx.history_complete
        and not current.uncertain
    ):
        # An example and a request to shorten it can both refer back to the
        # same instruction. Only follow a contiguous chain on this question.
        for index in range(len(ctx.learners) - 2, -1, -1):
            previous = ctx.learners[index]
            if previous.question_id != current.question_id or previous.epoch != current.epoch:
                break
            prior = teaching_checks(ctx.model_copy(update={"learners": ctx.learners[: index + 1]}))
            if "explain_direction" in prior:
                if re.search(r"\b(?:shorter|briefer|simpler)\b", current.text, re.I):
                    checks.append("shorter_illustration")
                for flag in ("explain_direction", "illustrate_evidence"):
                    if flag in prior and flag not in checks:
                        checks.append(flag)
                break
            if "demonstration_requested" not in prior:
                break
    return {
        "version": VERSION,
        **followup,
        "verified_spans": spans,
        "word_offsets": _echo_offsets(ctx),
        "checks": checks,
        "evidence": data,
        "current_event_id": ctx.learners[-1].event_id,
        "active_question_id": ctx.question_id,
    }


class _TurnExpired(TimeoutError):
    """The turn's own timer fired, distinct from an early provider error."""


async def _call(provider, stage, data, deadline, cancelled, timings):
    if cancelled and cancelled():
        raise TimeoutError
    schema, instructions = (Plan, PLANNER) if stage == "planner" else (Assessment, ASSESSOR)
    evidence = data["evidence"]
    voice_turn = evidence["learners"][-1]["modality"] == "voice_final"
    if (
        voice_turn
        and evidence["history_complete"]
        and not any(turn["uncertain"] for turn in evidence["learners"])
        and "demonstration_requested" in data["checks"]
        and {"explain_direction", "shorter_illustration"}.intersection(data["checks"])
        and "explanation_attempt" not in data["checks"]
    ):
        if stage == "planner":
            shorter = "shorter_illustration" in data["checks"]
            if "illustrate_evidence" in data["checks"]:
                schema = EvidenceIllustration
                instructions = SHORTER_EVIDENCE_EXAMPLE if shorter else EVIDENCE_EXAMPLE
            else:
                schema = Illustration
                instructions = SHORTER_ILLUSTRATION if shorter else ILLUSTRATION
        else:
            instructions += ILLUSTRATION_REVIEW
    if data.get("example_request") == "shorten" and stage == "planner":
        schema, instructions = Illustration, SHORTER_ILLUSTRATION
    request = request_for(
        stage,
        schema,
        instructions,
        data,
        voice_turn=voice_turn,
    )
    remaining = deadline - monotonic()
    if remaining <= 0:
        raise TimeoutError
    original = encode(request)
    # An event-loop timer can fire one clock tick before a second monotonic
    # reading crosses the deadline. The fired timer is authoritative.
    timer = asyncio.timeout(remaining)
    started = monotonic()
    try:
        async with timer:
            raw = await provider.complete(stage=stage, request=request, timeout=remaining)
    except TimeoutError:
        if timer.expired():
            raise _TurnExpired from None
        raise
    finally:
        if timings is not None:
            timings.append((stage, round((monotonic() - started) * 1000)))
    if timer.expired():
        raise _TurnExpired
    if original != encode(request) or (cancelled and cancelled()) or monotonic() >= deadline:
        raise TimeoutError
    result = strict_output(raw, schema)
    if isinstance(result, EvidenceIllustration):
        if result.example is None:
            raise ValueError("No safe illustration")
        observation = result.example.observation.strip().rstrip("., ")
        claim = result.example.claim.strip().rstrip(". ")
        # The sentence supplies its own connector. Check the remaining claim
        # for completeness before the independent reviewer sees the sentence.
        claim = re.sub(r"^(?:suggesting\b\s*)+", "", claim, flags=re.I)
        if not observation or not claim:
            raise ValueError("Incomplete illustration")
        # Assemble before origin checks, repetition checks and independent review.
        result = Illustration(
            target_refs=result.target_refs, sentence=f"{observation}, suggesting {claim}."
        )
    if isinstance(result, Illustration):
        if result.sentence is None:
            raise ValueError("No safe illustration")
        # Expand before all ordinary origin, teaching and independent release checks.
        result = Plan(
            intents=("help",),
            action="respond",
            claims=(),
            strategy="worked_example",
            credit="unknown",
            target_refs=result.target_refs,
            academic=True,
            segments=(_Text(kind="tutor_origin", text=result.sentence),),
            candidate=None,
        )
    # '@' cannot be an opaque worksheet ID. Expand before checking the full
    # target set, including duplicates and every affected non-active task.
    if "@" in result.target_refs:
        refs = tuple(data["active_question_id"] if r == "@" else r for r in result.target_refs)
        result = result.model_copy(update={"target_refs": refs})
    return result


# Send only known internal categories. Validation errors can contain the
# entire proposal, including untrusted or private strings.
_REPAIR = {
    "Not shorter": "compress_the_released_example_keep_the_same_observation_and_claim",
    "Inconsistent groups": "distinguish_the_total_from_the_size_of_each_group",
    "Reframed answer offer": "do_not_invite_a_second_attempt_to_obtain_the_answer",
    "Unsupported answer action": "no_claim_that_the_answer_will_be_changed",
    "Broken expression or sentence": "complete_operands_and_separate_sentences",
    "Missing expression": "complete_the_example_without_omitted_terms",
    "Unsupported quantity": "do_not_substitute_one_physical_quantity_for_another",
    "Solved simplified task": "restate_the_question_in_simple_words_leave_mechanism_open",
    "Selected method": "teach_comparison_on_an_unrelated_task_without_selecting",
    "Deferred confirmation": "teach_self_check_without_promising_a_verdict",
    "Credit for request": "perform_the_request_without_inventing_progress",
    "Unprovided explanation": "use_unrelated_example_leave_whole_reason_to_learner",
    "Worksheet topic in illustration": "use_an_observation_and_claim_unrelated_to_every_task",
    "Repeated inference": "put_the_inference_only_in_claim_and_omit_suggesting",
    "Split learner word": "use_whole_words_with_verified_offsets",
    "Assumed method": "ask_how_the_student_got_the_number_without_assuming_steps",
    "Narrowed recall": "offer_a_retrieval_method_without_feedback_on_the_guess",
    "Unchecked adjustment discrepancy": "flag_adjustment_mismatch_without_fixing_it",
    "Suggested interpretation": "teach_observation_method_no_suggested_setting_or_moods",
    "Deferred demonstration": "carry_out_the_requested_alternative_now",
    "Repeated unsuccessful strategy": "change_the_activity_not_just_the_wording",
    "Endorsed tentative calculation": "stay_neutral_do_not_confirm_or_reject_a_guess",
    "Reuse of target operands": "demonstrate_on_distinct_values_without_repeating_target",
    "Unresolved learner span": "use_verified_spans_exactly_or_omit_the_quote",
    "Empty learner span": "use_verified_spans_exactly_or_omit_the_quote",
    "Learner words in retained text": "replace_quotations_with_verified_echo_or_omit",
    "No grounded claim": "cite_verified_claim_or_use_unknown_for_request",
    "Unretained academic operation": "mark_task_content_and_feedback_academic",
    "Unbound release target": "copy_active_question_id_and_affected_ids_exactly",
    "Attributed number missing from learner evidence": "check_actual_operand_before_feedback",
    "Meaning-bearing token changed": "preserve_units_numbers_signs_and_qualifiers",
    "Unexpected candidate": "respond_without_any_candidate",
    "Unverified capture": "ask_which_words_to_use_without_proposing_a_candidate",
    "Unresolved capture context": "ask_which_words_to_use_without_proposing_a_candidate",
    "No authorized draft": "respond_without_any_candidate",
    "Unsafe origin separation or response length": "brief_direct_response_no_labels_or_promises",
}


async def decide(
    ctx: Context,
    provider: Provider | None = None,
    *,
    deadline: float | None = None,
    cancelled: Callable[[], bool] | None = None,
    live_reply=None,
    prepare_speech: Callable[[], None] | None = None,
    diagnostic_codes: list[str] | None = None,
    timings: list[tuple[str, int]] | None = None,
) -> Decision:
    # The offline harness can collect closed categories only. The production
    # service never supplies a sink or returns them on an application DTO.
    def record(code: str) -> None:
        if diagnostic_codes is not None:
            diagnostic_codes.append(code)

    deadline = min(deadline if deadline is not None else float("inf"), monotonic() + 10)
    stale = Decision(status="stale", released_text="")
    if (cancelled and cancelled()) or deadline <= monotonic():
        return stale
    if safe := deterministic(ctx):
        record("application." + safe.action)
        return safe
    if provider is None:
        return _UNAVAILABLE
    stage = "context"
    try:
        evidence = _evidence(ctx)
        repair = {}
        previous = None
        spoken = None
        if live_reply is not None:
            start = monotonic()
            # A reference to the published wording must use that wording. A
            # streaming proposal may still refer to an unreleased first draft.
            if "released_example" in evidence or (
                "illustrate_evidence" in evidence["checks"]
                and "demonstration_requested" in evidence["checks"]
                and not live_reply.ready.is_set()
            ):
                live_reply.discard()
            else:
                spoken = await live_reply.proposal()
            if timings is not None:
                timings.append(
                    ("live" if spoken else "live_wait", round(1000 * (monotonic() - start)))
                )
        for attempt in range(2):
            stage = "planner"
            if spoken and not attempt:
                plan = Plan(
                    intents=("help",),
                    action="respond",
                    claims=(),
                    strategy="worked_example"
                    if "demonstration_requested" in evidence["checks"]
                    else "socratic",
                    credit="unknown",
                    target_refs=(ctx.question_id,),
                    academic=True,
                    segments=(_Text(kind="tutor_origin", text=spoken),),
                    candidate=None,
                )
            else:
                if live_reply is not None and prepare_speech is not None:
                    prepare_speech()
                    prepare_speech = None
                plan = await _call(
                    provider, "planner", {**evidence, **repair}, deadline, cancelled, timings
                )
            record("plan." + plan.action)
            if plan.action == "abstain":
                break
            stage = "assembly"
            try:
                decision = _assemble(ctx, plan, evidence["checks"])
                if evidence.get("example_request") == "shorten" and len(
                    decision.released_text.split()
                ) >= len(evidence["released_example"].split()):
                    raise ValueError("Not shorter")
            except ValueError as exc:
                repair = {
                    "repair": [_REPAIR.get(str(exc), "verify_evidence_origin_action_or_limits")]
                }
                record("assembly." + repair["repair"][0])
                if str(exc) == "Learner words in retained text":
                    repair["verified_word_offsets"] = _echo_offsets(ctx)
                    if "demonstration_requested" in evidence["checks"]:
                        repair["repair"].append("avoid_three_word_labels")
                continue
            if (
                plan.academic
                and "repeat" not in plan.intents
                and any(
                    prior.question_id == ctx.question_id
                    and prior.strategy != "rephrase"
                    and render(prior.segments, ctx.learners).casefold().strip()
                    == decision.released_text.casefold().strip()
                    for prior in ctx.exposures
                )
            ):
                record("assembly.repeated_exposure")
                repair = {"repair": ["repetition", "usefulness"]}
                continue
            if previous == (decision.released_text, decision.candidate):
                record("assembly.unchanged_repair")
                break
            previous = decision.released_text, decision.candidate
            assessed = {
                **evidence,
                # Give the independent reader the exact operation once. Do not
                # anchor its judgment on a planner's claimed intent or credit.
                "target_refs": list(plan.target_refs),
                "cited_spans": [
                    e.model_dump(mode="json", exclude={"kind"}) for e in plan.learner_evidence
                ],
                "actual_operation": decision.model_dump(mode="json"),
            }
            binding = _binding(ctx, decision)
            stage = "assessor"
            verdict = await _call(provider, "assessor", assessed, deadline, cancelled, timings)
            stage = "verdict"
            record("verdict." + verdict.decision)
            for reason in verdict.reasons:
                record("reason." + reason)
            for field, value in verdict.model_dump().items():
                if field != "academic" and value is False:
                    record("veto." + field)
            if verdict.missing_assessed_component_disclosure != "none":
                record("exposure." + verdict.missing_assessed_component_disclosure)
            if verdict.academic != plan.academic:
                record("veto.academic_mismatch")
            if not set(verdict.target_refs) >= set(plan.target_refs):
                record("veto.omitted_target")
            _targets(ctx, verdict.target_refs)
            if verdict.permits(plan) and binding == _binding(ctx, decision):
                if live_reply is not None and spoken and not attempt:
                    live_reply.approved = True
                    if timings is not None:
                        timings.append(("live_approved", 0))
                return decision.model_copy(update={"checked_binding": binding})
            if verdict.decision != "revise" or not verdict.reasons:
                break
            repair = {
                "repair": list(verdict.reasons),
                "unreleased": decision.model_dump(mode="json"),
                "failed_checks": [
                    name
                    for name, value in verdict.model_dump().items()
                    if name != "academic" and value is False
                ],
                "disclosure_risk": verdict.missing_assessed_component_disclosure,
            }
    except IncompleteReply:
        record(stage + ".incomplete")
    except _TurnExpired:
        record(stage + ".expired")
        return stale
    except OverflowError:
        record(stage + ".over_budget")
        return _OVER_BUDGET
    except (ValueError, TypeError, KeyError, AttributeError, RuntimeError, OSError):
        record(stage + ".invalid_or_unavailable")
        if (cancelled and cancelled()) or deadline <= monotonic():
            return stale
    return RECOVERY
