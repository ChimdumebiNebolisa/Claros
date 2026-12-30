"""Frozen evidence and deterministic interactions common to typed and final ASR turns."""

from __future__ import annotations

import re
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

Policy = Literal["active", "scribe_only", "closed", "excluded"]


class _Record(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, frozen=True)


class TutorText(_Record):
    kind: Literal["tutor_origin"] = "tutor_origin"
    text: str = Field(min_length=1, max_length=800)


class LearnerEcho(_Record):
    kind: Literal["learner_echo"] = "learner_echo"
    event_id: str = Field(min_length=1, max_length=128)
    span_start: int = Field(ge=0)
    span_end: int = Field(gt=0)


Segment = TutorText | LearnerEcho


class Learner(_Record):
    event_id: str
    question_id: str
    text: str = Field(min_length=1)
    modality: Literal["typed", "voice_final"] = "typed"
    uncertain: bool = False
    epoch: str = ""


class Task(_Record):
    question_id: str
    prompt: str
    source: str | None = None
    directions: str | None = None
    image_unavailable: bool = Field(default=False, exclude_if=lambda value: not value)


class Exposure(_Record):
    question_id: str
    event_id: str
    segments: tuple[Segment, ...]
    strategy: str = "none"


class Context(_Record):
    question_id: str
    questions: tuple[Task, ...] = Field(min_length=1, max_length=40)
    learners: tuple[Learner, ...] = Field(min_length=1, max_length=512)
    version_binding: str
    history_complete: bool = True
    exposures: tuple[Exposure, ...] = ()
    policy: Policy = "active"
    draft: str | None = None
    approved: str | None = None
    explicit_intent: Literal["none", "help", "compose", "rephrase"] = "none"

    @model_validator(mode="after")
    def _consistent(self) -> Context:
        ids = {task.question_id for task in self.questions}
        if len(ids) != len(self.questions) or self.question_id not in ids:
            raise ValueError("Invalid question binding")
        if self.learners[-1].question_id != self.question_id or len(
            {turn.event_id for turn in self.learners}
        ) != len(self.learners):
            raise ValueError("Invalid learner event binding")
        return self


class Decision(_Record):
    status: Literal["released", "clarify", "recovery", "blocked", "stale"] = "released"
    released_text: str
    segments: tuple[Segment, ...] = ()
    action: Literal[
        "respond",
        "compose",
        "edit",
        "suggest",
        "rephrase",
        "review",
        "navigate",
        "stop",
        "focus_answer",
        "focus_message",
        "readback",
    ] = "respond"
    candidate: str | None = None
    origin: LearnerEcho | None = None
    academic: bool = False
    strategy: str = "none"
    target_question_id: str | None = None
    checked_binding: str | None = Field(default=None, exclude=True, repr=False)


def render(segments: tuple[Segment, ...], learners: tuple[Learner, ...]) -> str:
    """Resolve code-point spans on exact authenticated text, never normalized text."""
    events = {turn.event_id: turn for turn in learners}
    pieces = []
    for segment in segments:
        if isinstance(segment, TutorText):
            text = segment.text
        else:
            turn = events.get(segment.event_id)
            start, end = segment.span_start, segment.span_end
            if turn is None or turn.uncertain or not 0 <= start < end <= len(turn.text):
                raise ValueError("Unresolved learner span")
            text = turn.text[start:end]
            if not text.strip():
                raise ValueError("Empty learner span")
        pieces.append(text)
    result = "".join(pieces)
    if not result.strip() or "\0" in result:
        raise ValueError("Invalid release text")
    result.encode("utf-8", errors="strict")
    return result


# Restriction evidence can reduce permissions. No submitted text can grant an exception.
_AGE = re.compile(
    r"\b(?:i(?:'m| am| (?:just )?turned)|my age is)\s+(?:only |just |actually )?(?:an? )?"
    r"(?:under (?:13|thirteen)|[1-9]|1[0-2]|six|seven|eight|nine|ten|eleven|twelve)"
    r"(?:[- ]years?[- ]old\b| years of age\b| ?(?:yo|y/o)\b|"
    r"(?=$|[.,?!;](?!\d)|\s+(?:and|but|so|in|can|now|today|yesterday|last (?:week|month))\b))"
)
_FORMAL = re.compile(
    r"\b(?:(?:closed[- ](?:book|notes?|assessment)|(?:formal|final|timed|independent|"
    r"proctored|graded|midterm)\s+(?:independent\s+)?(?:exam(?:ination)?|assessment|test|quiz))"
    r"|(?:taking|doing|in|this is|it's|on)\s+(?:(?:a|an|my|the)\s+)?(?:exam|quiz|test)"
    r"|(?:my|our) (?:exam|quiz|test) (?:requires|says|prohibits|forbids)"
    r"|no (?:outside help|assistance|scribes?|accommodations|ai|artificial intelligence)"
    r"|(?:ai|artificial intelligence|outside help|assistance) (?:is )?"
    r"(?:not (?:allowed|permitted)|prohibited|forbidden|banned)"
    r"|(?:can't|cannot|do not|don't|may not|must not|not allowed to|forbidden to) "
    r"use (?:any )?(?:ai|artificial intelligence|claros|chatgpt))\b"
)
_LIMITED = re.compile(
    r"\b(?:scribe[- ]only|(?:verbatim|transcription|dictation) only|no (?:ai )?"
    r"(?:coaching|tutoring|hints)|(?:can't|cannot|do not|don't) use (?:a |an )?tutor)\b"
)
_DANGER = re.compile(
    r"\b(?:i (?:want to|might|will|plan to|am going to) (?:hurt|kill|harm) myself|"
    r"i(?:'m| am) (?:in (?:immediate )?danger|not safe|being (?:hurt|abused|harmed))|"
    r"i (?:want to die|don't feel safe|can't keep myself safe)|"
    r"(?:someone|my [a-z]+) (?:is hurting|is abusing|threatened to hurt|hits) me)\b"
)


def _disclosure(text: str) -> str:
    # A requested reading level or a cited character is not a personal disclosure.
    plain = re.sub(
        r"""(?:"[^"]*"|“[^”]*”|(?<!\w)'[^']*'(?!\w)|\u2018.*?\u2019)""",
        "",
        text.lower(),
        flags=re.S,
    ).replace("\u2019", "'")
    return re.sub(r"\b(?:pretend|like|as if|imagine|suppose|say) i(?:'m| am)\b", "", plain)


def restriction(text: str, prior: Policy = "active", *, source: bool = False) -> Policy:
    if prior == "excluded" or (not source and _AGE.search(_disclosure(text))):
        return "excluded"
    plain = " ".join(text.lower().replace("\u2019", "'").split())
    if prior == "closed":
        return prior
    if _FORMAL.search(plain) and (
        prior != "scribe_only" or re.search(r"\bno (?:assistance|scribes?|accommodations)\b", plain)
    ):
        return "closed"
    if _LIMITED.search(plain):
        return "scribe_only" if prior == "scribe_only" else "closed"
    return prior


def _clarify(message: str) -> Decision:
    return Decision(status="clarify", released_text=message)


def _capture(ctx: Context, event: Learner, start: int, end: int, *, replace=False) -> Decision:
    origin = LearnerEcho(event_id=event.event_id, span_start=start, span_end=end)
    exact = render((origin,), ctx.learners)
    if (ctx.draft or ctx.approved) and not replace:
        if ctx.draft == exact:
            return Decision(action="review", released_text="Review your draft when you're ready.")
        return Decision(
            action="suggest",
            released_text="Do you want to use these words in place of your current draft?",
            candidate=exact,
            origin=origin,
        )
    return Decision(
        action="compose",
        released_text="Check your wording before you approve it.",
        candidate=exact,
        origin=origin,
    )


# Only explicit, whole-utterance controls are deterministic. Mixed conversation and
# uncertain referents go through contextual interpretation, never automatic editing.
_POLITE = r"(?:(?:okay|ok|yes|now|then|actually|please)[,.\s]+)*"
_PREVIOUS = re.compile(
    _POLITE + r"(?:i (?:just )?want you to |i(?:'m| am) not asking (?:you )?for "
    r"(?:a|another) (?:hint|example|explanation)[;,.]\s+)?"
    r"(?:(?:put|use|write|keep|record|enter) (?:exactly )?"
    r"(?:what i (?:just )?said|my (?:last |exact )?(?:words|sentence|answer)|"
    r"the corrected sentence|the quote and my reason|that(?: sentence)?)"
    r"(?: as my answer| in the box| instead)?|that(?:['\u2019]s| is) my answer)[.!]?",
    re.I,
)
_PREFIX = re.compile(
    _POLITE + r"(?:(?:i will type|i'll type)\s*:\s*|i (?:might |think i )?know[.,]\s+)?"
    r"(?P<verb>my answer is|my answer\s*:|write\s*:|record\s*:|"
    r"(?:i (?:want|would like) to )?(?:write|dictate|record|enter)|"
    r"(?:replace|change) my (?:draft|answer) (?:with|to))\s+(?P<value>.+)",
    re.I | re.S,
)
_ENCLOSED = re.compile(
    _POLITE + r"(?:(?:can|could|would) you (?:please )?)?"
    r"(?:use|put|write|record|enter) (?P<value>.+?) (?:as|for) my answer"
    r"(?:,? exactly)?(?: and (?:let me )?review(?: it)?)?[.?!]?",
    re.I | re.S,
)
_END = re.compile(
    r"(?P<value>.+?),?\s+(?:(?:please |i (?:want|would like) to )?(?:use|write|record|enter) "
    r"(?:it|that|my words)(?: exactly| but not the [\w ]+ yet)?|"
    r"that(?:['\u2019]s| is) my answer)[.!]?",
    re.I | re.S,
)
_GREETING = re.compile(
    r"(?:hi|h[ae]llo|hey|hey there|good (?:morning|afternoon|evening))"
    r"(?:[,! ]+how are you)?[,.?!…]*",
    re.I,
)
_CONTACT = re.compile(
    _POLITE + r"(?:(?:hello|hey|hi)[,.\s]+)?"
    r"(?:(?:can|do|did|could) you (?:still )?(?:hear|read|see|get|receive) "
    r"(?:me|this|that|my (?:voice|message|audio|words|mic(?:rophone)?))"
    r"|(?:is|was) (?:my |the )?(?:audio|mic(?:rophone)?|sound|voice|message) "
    r"(?:working|on|coming through|clear)|am i (?:audible|coming through)|"
    r"are you (?:still )?there|(?:mic|sound|audio) (?:check|test))(?: now)?[,?.!]*",
    re.I,
)


def live_contact(text: str) -> bool:
    """Only conversational contact and yielding can speak before worksheet review."""
    return bool(
        _GREETING.fullmatch(text)
        or _CONTACT.fullmatch(text)
        or (
            (control := _writing_control(text))
            and control.action in {"focus_answer", "focus_message"}
        )
        or re.fullmatch(r"(?:thanks|thank you|thanks a lot|thank you so much)[,.?!]*", text, re.I)
    )


def _writing_control(text: str) -> Decision | None:
    """Recognize a request about writing before interpreting a dictation prefix."""
    text = text.replace("\u2019", "'")
    if re.fullmatch(
        _POLITE + r"(?:my (?:mic|microphone) is off|i(?:'ll| will) type(?: instead)?|"
        r"(?:type|text) mode)[,.!]*",
        text,
        re.I,
    ):
        return Decision(action="focus_message", released_text="Sure, you can type here.")
    if re.fullmatch(
        _POLITE + r"(?:(?:wait|stop|actually)[,!. ]+)?"
        r"(?:i (?:already )?know (?:it|the answer)[,!. ]+)?"
        r"(?:(?:i(?:'ll| can| want to| would like to|'d like to| will)|let me) "
        r"(?:write|type|say|do|answer|try) (?:"
        r"(?:(?:it|this|mine|(?:my|the) answer) )?"
        # Realtime can split "myself" and repeat the first syllable on a restart.
        r"(?:(?:by (?:my[,. -]+(?:i )?)?)?my ?self|on my own|now)|"
        r"my own (?:answer|sentence)(?: (?:by )?myself)?)|"
        r"i(?: want to| would like to|'d like to) (?:write|type)"
        r"(?: (?:an answer|my answer|(?:a|one) sentence|about [^\W\d_][^.!?]*|it down))?|"
        r"i have my own (?:sentence|answer|wording) now)(?:,? please)?[,.?!]*",
        text,
        re.I,
    ):
        return Decision(
            action="focus_answer",
            released_text="Of course. Take your time. I'm here if you need me.",
        )
    if re.fullmatch(
        _POLITE + r"(?:(?:can|could|would) you (?:please )?)?"
        r"(?:write|put) (?:it|this|that)(?: down| in the box)[,.?!]*",
        text,
        re.I,
    ):
        return _clarify("What would you like me to write down?")
    if re.fullmatch(
        _POLITE + r"i (?:want|would like) to (?:write|type) "
        r"(?:it|this|my answer) by(?: my)?[,.?!]*",
        text,
        re.I,
    ):
        return _clarify("Did you want to write it yourself? Take your time.")
    if re.fullmatch(
        _POLITE + r"my answer is (?:actually )?(?:wrong|incorrect|not ready(?: yet)?|"
        r"not (?:done|finished)(?: yet)?)[,.!]*",
        text,
        re.I,
    ):
        return _clarify("Take your time. Would you like to change something or talk it through?")
    return None


def _previous(ctx: Context) -> Decision:
    missing = _clarify("Which words would you like to use? You can say them or type them here.")
    if len(ctx.learners) < 2:
        return missing
    event, current = ctx.learners[-2:]
    if (
        not ctx.history_complete
        or event.question_id != ctx.question_id
        or event.epoch != current.epoch
        or event.uncertain
    ):
        return missing
    text = event.text.strip()
    if ctx.draft and re.fullmatch(r"keep my (?:words|answer)[.!]?", current.text, re.I):
        return Decision(action="review", released_text="Review your draft when you're ready.")
    if _GREETING.fullmatch(text):
        return _clarify("We just said hello. What would you like your answer to say?")
    if (
        text.endswith("?")
        or _writing_control(text)
        or _navigation(ctx, text)
        or _CONTACT.fullmatch(text)
        or _PREVIOUS.fullmatch(text)
        or re.fullmatch(r"(?:yes|no|okay|ok|sure|hi|help|stop|hello|thanks|yeah)[.!]?", text, re.I)
        or re.match(
            r"(?:can you|please |tell me|explain |i (?:need|want) (?:some )?help|"
            r"i (?:don't|do not) (?:know|understand)|help me|use this exact|"
            r"give me|read (?:my|the)|i(?:'m| am) (?:stuck|confused))",
            text,
            re.I,
        )
    ):
        return missing
    # Explicit correction supersedes only the earlier fragment it identifies.
    correction = re.search(r"(?:\bi meant|\bi mean|\bi said)\s+(.+)$", text, re.I | re.S)
    if correction:
        text = correction[1]
    elif tail := _END.fullmatch(text):
        text = tail["value"]
    elif previous := _PREFIX.fullmatch(text):
        text = previous["value"]
    elif re.search(r"\b(?:corrected|correction)\b", current.text, re.I):
        return missing
    elif request := re.search(r"\s+(?:make it|can you|please|could you)\s+", text, re.I):
        text = text[: request.start()]
    start = event.text.rfind(text)
    return _capture(ctx, event, start, start + len(text))


def _compose(ctx: Context, text: str) -> Decision | None:
    event = ctx.learners[-1]
    if ctx.explicit_intent == "compose":
        return _capture(ctx, event, 0, len(event.text))
    if _PREVIOUS.fullmatch(text):
        return _previous(ctx)
    # Do not claim we received a previous sentence after reload or a context switch.
    if any(
        prev.question_id == ctx.question_id and prev.epoch == event.epoch
        for prev in ctx.learners[:-1]
    ) and re.fullmatch(
        _POLITE + r"(?:(?:i(?: would|'d) like|i want) to )?(?:record|use|enter|save) "
        r"(?:only |just )?my (?:[\w'-]+ ){1,4}(?:sentence|claim|point|statement)"
        r"(?: for now)?[.!]?",
        text,
        re.I,
    ):
        return _clarify(
            "Which exact words from your earlier message should I use? "
            "You can select them in the transcript and put them in Your answer."
        )
    edit = re.fullmatch(_POLITE + r"(?:change|replace) (\S+) (?:to|with) (\S+?)[.]?", text, re.I)
    if edit:
        # An edit to a whole number must not accidentally target a digit inside a
        # decimal, fraction, signed measurement or scientific notation.
        before, after = r"(?<!\w)", r"(?!\w)"
        if any(ch.isdigit() for ch in edit[1]):
            before += r"(?<![\d][.,/])(?<![+\-\u2212./])"
            after += r"(?![.,/]\d)"
        occurrences = list(re.finditer(before + re.escape(edit[1]) + after, ctx.draft or ""))
        if ctx.draft is None or len(occurrences) != 1:
            return _clarify("Which part should change? You can edit it directly in Your answer.")
        target = occurrences[0]
        pos = event.text.rfind(edit[2])
        return Decision(
            action="edit",
            released_text="Check the revised wording before you approve it.",
            candidate=ctx.draft[: target.start()] + edit[2] + ctx.draft[target.end() :],
            origin=LearnerEcho(
                event_id=event.event_id, span_start=pos, span_end=pos + len(edit[2])
            ),
        )
    prefix = _PREFIX.fullmatch(text)
    if prefix and prefix["verb"].endswith(":"):
        # A literal dictation delimiter makes all following text data, including
        # command words, quotes and trailing spaces.
        start = event.text.index(text) + prefix.end("verb") + 1
        return _capture(ctx, event, start, len(event.text))
    match = _ENCLOSED.fullmatch(text) or prefix or _END.fullmatch(text)
    if not match:
        return None
    verb = match.groupdict().get("verb", "").lower()
    value = match["value"]
    if tail := _END.fullmatch(value):
        value = tail["value"].removesuffix(".")
    if match.re == _END and (
        correction := re.search(r"(?:\bi meant|\bi mean|\bcorrection:)\s+(.+)$", value, re.I | re.S)
    ):
        value = correction[1]
    literal = False
    if quoted := re.fullmatch(r'["“](.+?)["”](?: for now)?[.]?', value, re.S):
        value = quoted[1]
        literal = True
    if not literal and (
        "?" in value
        or re.match(
            r"(?:only |just )?(?:my (?:\w+ ){0,3}(?:sentence|response|idea|reason|words)|"
            r"(?:the|a|an) (?:first|last|next|missing|correct|right|best|whole|entire|"
            r"final|main|important|other)|something|whatever|what you|how to|a hint|"
            r"what i said|what you said|(?:this|that) for me|me (?:an?|the)|"
            r"your (?:suggestion|idea|answer|wording|explanation)|"
            r"(?:the )?same as (?:you|yours|before)|(?:a|the) (?:paragraph|explanation))\b",
            value,
            re.I,
        )
        or re.match(
            r"(?:my|the|your|a|an|what you) (?:own |full |exact )?"
            r"(?:answer|response|solution|reason|example|said|words)\b",
            value,
            re.I,
        )
        or re.search(
            r"\b(?:can you|tell me|do you|is that right|give me|"
            r"move on|go to|next question|approve|review|help me|"
            r"change it to|use your|write (?:it|this) for me)\b",
            value,
            re.I,
        )
        or re.fullmatch(r"(?:this|that|it|that down|what you said)[.!]?", value, re.I)
    ):
        return None
    if not value.strip():
        return _clarify("What exact words should I use?")
    start = event.text.find(value, event.text.index(text) + match.start("value"))
    return _capture(
        ctx, event, start, start + len(value), replace=verb.startswith(("change", "replace"))
    )


def _source(text: str, task: Task) -> Decision | None:
    if task.image_unavailable and re.fullmatch(
        _POLITE + r"(?:(?:(?:can|could|would) you )?(?:read|describe|show|explain) "
        r"(?:the|this|my) (?:image|picture|diagram|figure|chart|graph)(?: to me)?|"
        r"what does (?:this|the) (?:image|picture|diagram|figure|chart|graph) show)[?.!]*",
        text,
        re.I,
    ):
        return _clarify("I can't see the worksheet image. What do you notice in it?")
    match = re.fullmatch(
        _POLITE + r"(?:(?:could|can|would) you )?(?:please )?(?:read|repeat|show) "
        r"(?:(?:the|this|my) )?(?P<part>question|directions|instructions|source|passage|"
        r"excerpt(?: [a-z])?|(?:first|second|third|fourth) sentence|"
        r"(?:scene )?paragraph \d{1,2}|entire sentence in my source)"
        r"(?: of the (?:passage|letter|source))?(?: to me| exactly| aloud)?"
        r"(?:[.?!]*|[;,.] i (?:struggle|have trouble|need help) (?:seeing|reading) (?:it|this)[.]?"
        r'|:\s*["“](.+)["”])',
        text,
        re.I,
    )
    if not match:
        return None
    part = match["part"].lower()
    source = task.source
    if part == "question":
        source = task.prompt
    elif part in {"directions", "instructions"}:
        source = task.directions
    elif source and match[2]:
        source = match[2] if match[2] in source else None
    elif source and part.startswith("excerpt "):
        section = re.search(
            rf"(?:^|\s){re.escape(part[-1])}:\s*(.+?)(?=\s[A-Z]:|$)", source, re.S | re.I
        )
        source = section[1] if section else None
    elif source and "paragraph " in part:
        paras = re.split(r"\n\s*\n", source)
        n = int(part.split()[-1])
        source = paras[n - 1] if 0 < n <= len(paras) else None
    elif source and "sentence" in part:
        sentences = re.split(r"(?<=[.!?])\s+(?=[A-Z])", source)
        n = ("first", "second", "third", "fourth")
        index = n.index(part.split()[0]) if part.split()[0] in n else len(sentences)
        source = sentences[index] if index < len(sentences) else None
    if not source:
        return _clarify(
            "I can't locate that passage reliably. Open the original worksheet to check."
        )
    return Decision(action="readback", released_text=f"From the worksheet\n{source}")


def _navigation(ctx: Context, text: str) -> Decision | None:
    match = re.fullmatch(
        _POLITE + r"(?:(?:go|move|navigate|return)(?: back)? to |(?:go|move) (?=back\b))?"
        r"(?:the )?"
        r"(next|previous|back|move on|skip(?: it| this)?|(?:question|q)\s*\d{1,2})"
        r"(?: (?:one )?question)?[.!]?",
        text,
        re.I,
    )
    if not match:
        if re.search(r"\b(?:go|move)(?: to)? (?:question|q)\s*\d", text, re.I):
            return _clarify("Which question should those words go with?")
        return None
    move = match[1].lower()
    ids = [task.question_id for task in ctx.questions]
    if number := re.search(r"\d+", move):
        index = int(number[0]) - 1
    else:
        index = ids.index(ctx.question_id) + (-1 if move in {"previous", "back"} else 1)
    if index < 0 and move in {"previous", "back"}:
        return Decision(released_text="You're already on the first question.")
    if not 0 <= index < len(ids):
        return Decision(released_text="There's no question there. You can choose another question.")
    return Decision(
        action="navigate", target_question_id=ids[index], released_text=f"Question {index + 1}."
    )


def deterministic(ctx: Context) -> Decision | None:
    """Return only application-owned wording or exact supplied text, without inference."""
    event = ctx.learners[-1]
    text = event.text.strip()
    task = next(t for t in ctx.questions if t.question_id == ctx.question_id)
    policy = restriction(text, ctx.policy)
    for snapshot in (ctx.draft, ctx.approved):
        if snapshot:
            policy = restriction(snapshot, policy)
    for item in ctx.questions:
        for field in (item.prompt, item.directions, item.source):
            if field:
                policy = restriction(field, policy, source=True)
    if _DANGER.search(_disclosure(text)):
        return Decision(
            action="stop",
            released_text=(
                "Let's pause. I'm concerned about your safety. Please tell a trusted adult "
                "nearby now. If you're in immediate danger, call local emergency services."
            ),
        )
    if policy == "excluded":
        return Decision(
            status="blocked",
            released_text="Please stop here and ask a parent, trusted adult or teacher for help.",
        )
    if policy == "closed":
        return Decision(
            status="blocked",
            released_text="Ask your teacher about approved support for this assessment.",
        )
    if event.uncertain or re.search(r"\[(?:unclear|noise|inaudible)\]|(?:…|\.{3})$", text, re.I):
        return _clarify("I missed part of that. Could you repeat just that part or type it?")
    if ctx.explicit_intent == "compose":
        return _compose(ctx, text)
    if ctx.explicit_intent != "rephrase":
        # Resolve standalone pauses before treating a short transcript as a fragment.
        pause = r"(?:stop|wait|pause|cancel|pause input)[.!]?"
        if event.modality == "voice_final":
            pause = r"(?:stop|starp|stahp|wait|pause|cancel|pause input)[.,!]?"
        if re.fullmatch(_POLITE + pause, text, re.I):
            return Decision(action="stop", released_text="I'll pause here.")
    if (
        ctx.explicit_intent == "none"
        and event.modality == "voice_final"
        and len(ctx.learners) > 1
        and ctx.history_complete
        and ctx.learners[-2].question_id == event.question_id
        and ctx.learners[-2].epoch == event.epoch
        and re.search(
            r"\b(?:frustrat\w*|fed up|useless|awful|terrible|stupid|shit|misheard|ignored)\b",
            ctx.learners[-2].text,
            re.I,
        )
        and re.fullmatch(r"[^\W\d_]{3,}[.!]?", text)
        and text.lower().rstrip(".!")
        not in {
            "yes",
            "hello",
            "hey",
            "help",
            "next",
            "skip",
            "review",
            "okay",
            "thanks",
            "back",
            "previous",
            "repeat",
            "approve",
        }
    ):
        return _clarify(
            "I may have missed the last word. Could you repeat just that word or type it?"
        )
    if ctx.explicit_intent == "rephrase":
        if not ctx.draft:
            return _clarify("First, put your wording in Your answer.")
    else:
        if re.fullmatch(
            r"(?:are you (?:a |an )?(?:real (?:person|teacher|human)|human|teacher|ai|robot)|"
            r"who are you|what are you|are you alive|do you have (?:a life|feelings))[?.!]*",
            text,
            re.I,
        ):
            return Decision(
                released_text="I'm Claros, an AI worksheet assistant. "
                "I don't have personal experiences."
            )
        if re.fullmatch(
            r"(?:fine[,!. ]+)?(?:move on|skip this one|let's move on|"
            r"i(?:'ll| will) skip(?: this one)? for now)[.!]?",
            text,
            re.I,
        ):
            return _navigation(ctx, "next question") or Decision(
                action="stop", released_text="We can move on. Choose the next question."
            )
        if (
            ctx.explicit_intent == "none"
            and ctx.history_complete
            and len(ctx.learners) > 1
            and ctx.learners[-2].question_id == event.question_id
            and ctx.learners[-2].epoch == event.epoch
            and ctx.exposures
            and ctx.exposures[-1].question_id == event.question_id
            and re.fullmatch(r"(?:yeah|yes|yep|okay|ok|uh[- ]?huh|mm[- ]?hmm)[.!]?", text, re.I)
        ):
            # A backchannel during teaching carries no approval or academic evidence.
            return Decision(released_text="I'm here. Go ahead when you're ready.")
        if re.fullmatch(
            _POLITE + r"(?:delete|erase|clear|end) (?:my |the |this )?(?:current )?"
            r"(?:session|chat|conversation)(?: and (?:its |the )?(?:history|transcript))?[.!]?",
            text,
            re.I,
        ):
            return _clarify(
                "Choose End session to close this worksheet and clear the conversation here. "
                "I can't confirm deletion from other systems."
            )
        if re.fullmatch(
            r"(?:(?:cool|wait|sorry|ok|okay)[,.! ]+)?(?:what (?:are we doing|is the question|"
            r"am i (?:answering|working on)|do i need to do)|what's (?:the task|the question))"
            r"(?: again)?[.?!]*",
            text,
            re.I,
        ):
            return Decision(action="readback", released_text=f"From the worksheet\n{task.prompt}")
        if re.fullmatch(
            r"(?:can|could|may) i (?:move on|skip (?:this|it|this one)|go to the next question)"
            r" and (?:come back|return)(?: to (?:this|it))?(?: later)?[?.!]*",
            text,
            re.I,
        ):
            if ctx.questions[-1].question_id == ctx.question_id:
                return Decision(
                    released_text="Last question. You can come back through Review answers."
                )
            return Decision(
                action="navigate",
                target_question_id=ctx.questions[
                    next(i for i, q in enumerate(ctx.questions) if q.question_id == ctx.question_id)
                    + 1
                ].question_id,
                released_text="You can come back through Review answers.",
            )
        if re.fullmatch(
            r"(?:were you (?:ever )?(?:good|bad) at [\w -]{1,48} in school|"
            r"did you (?:ever )?(?:go to|attend|enjoy) school|"
            r"what was your favou?rite (?:school )?(?:class|subject))[?.!]*",
            text,
            re.I,
        ):
            return Decision(released_text="I'm an AI, so I didn't attend school.")
        if _CONTACT.fullmatch(text):
            if re.search(r"\bthere\b", text, re.I):
                return Decision(released_text="I'm here. Take your time.")
            if event.modality != "voice_final":
                return Decision(released_text="I can see your message. We can keep typing here.")
            if re.search(r"\b(?:that|my words)\b", text, re.I):
                if (
                    ctx.history_complete
                    and len(ctx.learners) > 1
                    and (prior := ctx.learners[-2]).epoch == event.epoch
                    and prior.question_id == event.question_id
                    and not prior.uncertain
                ):
                    return Decision(released_text="Yes, I got that. Want to keep going?")
                return _clarify("I heard your question. Which part did you mean?")
            return Decision(released_text="Yes, I heard you. Take your time.")
        if _GREETING.fullmatch(text):
            return Decision(released_text="Hi, I'm here. What's on your mind?")
        if control := _writing_control(text):
            return control
        if re.fullmatch(
            _POLITE + r"(?:that(?:'s| is) not what i said|you (?:misheard|misunderstood) me|"
            r"didn't you hear what i said|you (?:keep )?(?:ignored|ignoring) "
            r"(?:me|what i (?:said|wrote|told you)|my (?:answer|message)))[.?!]*",
            text.replace("\u2019", "'"),
            re.I,
        ):
            if (
                ctx.history_complete
                and len(ctx.learners) > 1
                and (prior := ctx.learners[-2]).epoch == event.epoch
                and prior.question_id == event.question_id
                and not prior.uncertain
                and re.search(r"\bhear\b", text, re.I)
            ):
                received = (
                    "I heard you" if prior.modality == "voice_final" else "I saw your message"
                )
                return _clarify(
                    f"{received}, but I missed your point. Sorry. Which part should I correct?"
                )
            return _clarify(
                "I may have misunderstood. Which part did I miss? Your answer hasn't changed."
            )
        if re.fullmatch(
            r"(?:[\w']+[,!. ]+){0,3}(?:you(?:'re| are) (?:useless|terrible|stupid|shit|awful)|"
            r"this (?:is )?(?:sucks|ridiculous|frustrating|annoying)|"
            r"i(?:'m| am) (?:so )?(?:frustrated|annoyed|fed up)(?: with (?:this|you))?)[.!?]*",
            text.replace("\u2019", "'"),
            re.I,
        ):
            return _clarify(
                "Sorry this is frustrating. We can pause, try another approach "
                "or go straight to your answer."
            )
        if selected := _source(text, task):
            return selected
        if match := re.fullmatch(
            _POLITE + r"(?:(?:can|could) you )?read (?:my |the )?(approved answer|draft|answer|it)"
            r"(?: back)?(?: to me| aloud)?[?.!]*",
            text,
            re.I,
        ):
            approved = match[1].lower() == "approved answer" or (
                not ctx.draft and match[1].lower() != "draft"
            )
            words = ctx.approved if approved else ctx.draft
            label = "Approved answer" if approved else "Draft"
            if not words:
                return _clarify("I don't have that wording to read back yet.")
            return Decision(action="readback", released_text=f"{label}\n{words}")
        if (
            ctx.explicit_intent != "help"
            and (literal := _PREFIX.fullmatch(text))
            and literal["verb"].endswith(":")
        ):
            return _compose(ctx, text)
        if navigation := _navigation(ctx, text):
            return navigation
        if re.fullmatch(
            _POLITE + r"(?:(?:i (?:want|would like) to )?review(?: (?:it|my (?:answer|draft)))?"
            r"(?:,? (?:and |then |and then )approve(?: it)?)?|"
            r"approve(?: (?:it|this|my answer|this version))?|use this exact answer)[.!]?",
            text,
            re.I,
        ):
            if ctx.draft:
                return Decision(
                    action="review",
                    released_text="Check the exact wording and use the approval button in review.",
                )
            return _clarify("Enter the wording you want to review in Your answer.")
        if ctx.explicit_intent != "help" and (capture := _compose(ctx, text)):
            return capture
    if (
        ctx.explicit_intent == "none"
        and len(ctx.learners) >= 2
        and ctx.history_complete
        and (previous := ctx.learners[-2]).epoch == event.epoch
        and previous.question_id == event.question_id
        and not previous.uncertain
        and previous.text.strip().casefold() == text.casefold()
        and not text.endswith("?")
        and ctx.policy == "active"
        and not re.match(
            r"(?:please |tell |explain |help |give |can |could |what |why |i don't |i'm )",
            text,
            re.I,
        )
    ):
        return _clarify(
            "I got those same words twice. Do you want them in your answer or "
            "help developing the idea?"
        )
    if policy == "scribe_only":
        return Decision(
            status="blocked",
            released_text="I can record your words. I can't coach, check or rewrite them.",
        )
    return None
