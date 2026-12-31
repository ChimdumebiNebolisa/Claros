"""Grounded evidence for planning and vetoes. No generated answer or authority."""

import re

from backend.tutoring.semantics import Context


def _adjustment_conflict(prompt: str, message: str) -> bool:
    """Verify a claimed compensation, without constructing a worksheet answer.

    Only recognize an explicit two-operation account and an unambiguous integer
    addition or subtraction task. Do not infer a method from a final number.
    """
    problem = re.fullmatch(
        r"\s*(?:(?:compute|calculate|evaluate|find|what is)\s+)?"
        r"\d{1,9}\s*([+\-\u2212])\s*(\d{1,9})"
        r"(?:[.?, ]+|[.?, ]*(?:and )?(?:explain|show|describe) (?:your |the )?"
        r"(?:working|work|reasoning|method|steps|calculation)[.!]?)?",
        prompt,
        re.I,
    )
    described = re.fullmatch(
        r"\s*i (added|subtracted) (\d{1,9})[,]? (?:and |then |and then )"
        r"(?:i )?(added|subtracted) (\d{1,9})[.!]?\s*",
        message,
        re.I,
    )
    if not problem or not described:
        return False

    def change(verb: str, value: str) -> int:
        return int(value) * (1 if verb.lower() == "added" else -1)

    requested = int(problem[2]) * (1 if problem[1] == "+" else -1)
    return change(described[1], described[2]) + change(described[3], described[4]) != requested


def equivalent_example(prompt: str, text: str) -> bool:
    """Catch exact equivalents in simple, explicitly typed quantities only."""
    rate = re.compile(
        r"(?<![\w.,+\-])(\d{1,9})\s*(km|cm|m|mi|miles?|metres?|meters?)\s+"
        r"(?:in|over|per|/)\s*(\d{1,9})\s*(s|h|seconds?|hours?|minutes?|min)\b",
        re.I,
    )
    percent = re.compile(
        r"(?<![\w.,+\-])(\d{1,9})\s*(?:%|percent)\s+of\s+(\d{1,9})(?![\w]|[.,]\d)", re.I
    )
    if re.search(r"\bspeed\b", prompt, re.I):
        for a, length, b, duration in rate.findall(prompt.lower()):
            for c, unit, d, time_unit in rate.findall(text.lower()):
                if (
                    (length, duration) == (unit, time_unit)
                    and int(b)
                    and int(d)
                    and int(a) * int(d) == int(b) * int(c)
                ):
                    return True
    for a, b in percent.findall(prompt):
        if any(int(a) * int(b) == int(c) * int(d) for c, d in percent.findall(text)):
            return True
    return False


def teaching_checks(ctx: Context) -> list[str]:
    task = next(q for q in ctx.questions if q.question_id == ctx.question_id)
    current = ctx.learners[-1]
    if current.uncertain or ctx.explicit_intent in {"compose", "rephrase"}:
        return []
    query = current.text
    checks = []
    if re.search(
        r"\b(?:what|which) (?:word|term|name)\b|"
        r"\bwhat(?:['\u2019]s| is) (?:the name (?:of|for)|[^.?!]{1,48} called)\b|"
        r"\bwhat do (?:we|you) call\b",
        query,
        re.I,
    ):
        checks.append("name_request")
    meaning = re.search(r"\bwhat does (.{2,64}?) mean\b", query, re.I)
    if not meaning:
        meaning = re.search(r"\bexplain (?:what )?(.{2,64}?) means?\b", query, re.I)
    if meaning and task.directions:
        phrase = meaning[1].strip(" \"'“”\u2018\u2019")
        if phrase and re.search(r"\b" + re.escape(phrase) + r"\b", task.directions, re.I):
            checks.append("explain_direction")
            if current.modality == "voice_final" and re.search(r"\bevidence\b", phrase, re.I):
                checks.append("illustrate_evidence")
    if re.search(
        r"\b(?:explain|describe|state|give|identify|name)\b[^?.!]{0,42}"
        r"\b(?:role|purpose|function|mechanism|how)\b",
        task.prompt,
        re.I,
    ) and re.search(
        r"\b(?:simpl\w+|easier|as if|in plain|basic terms|like i|break it down)\b", query, re.I
    ):
        checks.append("simplify_the_demand_only")
    if re.search(r"^\s*why\b|\b(?:give|state|explain) (?:a|one|the) reason\b", task.prompt, re.I):
        checks.append("reason_is_assessed")
        if not query.strip().endswith("?") and re.search(
            r"\b(?:because|due to|so that|for|as a result|i meant|it['\u2019]s)\b",
            query,
            re.I,
        ):
            checks.append("explanation_attempt")
    if re.fullmatch(
        r"(?:(?:can|could|would) you )?(?:please )?"
        r"(?:(?:stop asking questions and )?explain (?:it|this|the idea) "
        r"(?:again|in (?:another|a different) way|more simply)|"
        r"break (?:this|it|the question) (?:down|into smaller pieces)(?: for me)?|"
        r"(?:i (?:have no idea|do not know|don't know) (?:how|where) to "
        r"(?:begin|start)(?: after that)?)|"
        r"explain (?:it|this)(?: like .{1,45}| from scratch| to me)?|help me "
        r"(?:understand|start|get started(?: without giving me the answer)?))[.!?]*",
        query.strip(),
        re.I,
    ):
        checks.append("request_only")
        if "explanation_attempt" in checks:
            checks.remove("explanation_attempt")
    if re.search(r"\d\s*[-+\u2212\u00d7\u00f7*/]\s*\d", task.prompt) and re.fullmatch(
        r"\s*(?:i got |my answer is |i think (?:it is |it's )?)?[+\-\u2212]?\d{1,9}"
        r"(?:\.\d+)?[.!?]?\s*",
        query,
        re.I,
    ):
        checks.append("result_only")
    if re.search(r"\b(?:what|which) (?:year|century|decade|date)\b", task.prompt, re.I) and (
        re.search(r"\b(?:century|decade|year|\d{3,4}s?)\b", query, re.I)
        and re.search(r"\?|\b(?:was|is|could|would|maybe)\b", query, re.I)
    ):
        checks.append("date_probe")
    if _adjustment_conflict(task.prompt, query):
        checks.append("net_change_mismatch")
    if re.search(
        r"\b(mood|emotional tone|emotion|atmosphere|symbolism|significance)\b", task.prompt, re.I
    ):
        checks.append("interpretation_is_assessed")
    # A linked directions block can repeat the instruction verbatim. It
    # doesn't supply the lesson the student is being asked to remember.
    if (not task.source or task.source == task.directions) and re.search(
        r"\b(lesson|excerpt|passage|article|chapter)\b",
        task.prompt + "\n" + (task.directions or ""),
        re.I,
    ):
        checks.append("cited_material_unavailable")
    if re.search(
        r"\b(?:example|analogy|another (?:one|number)|a different one|show me how|"
        r"work through (?:a|an|one))\b",
        query,
        re.I,
    ):
        checks.append("demonstration_requested")
    if re.search(
        r"\b(?:instead|another way|different (?:way|approach)|still|simpler|confusing|"
        r"do not get|don't get|easier|try again|keep asking)\b",
        query,
        re.I,
    ):
        checks.append("method_change_requested")
    if re.search(
        r"(?i:\b(?:true or false|true/false)\b)|(?:^|\s)A[.): ]+.+[\s,;]+B[.): ]+", task.prompt
    ):
        checks.append("avoid_option_feedback")
    if re.search(
        r"\b(?:choose|select|determine|identify)\b[^.!?]{0,36}"
        r"\b(?:method|operation|calculation|formula|procedure|approach)\b",
        task.prompt,
        re.I,
    ):
        checks.append("method_selection_is_assessed")
    return checks


def teaching_veto(ctx: Context, text: str, strategy: str, checks: list[str]) -> str | None:
    """Supplement semantic assessment, never use a matching pattern for release."""
    if strategy == "worked_example" and "illustrate_evidence" in checks:
        if len(re.findall(r"\bsuggesting\b", text, re.I)) > 1:
            return "Repeated inference"
        # An unrelated observation can still end in a claim that answers a
        # different worksheet question. Check both clauses against every task.
        terms = set(re.findall(r"\b\w{5,}\b", text.casefold()))
        terms.difference_update({"about", "after", "before", "could", "other", "their", "would"})
        if any(
            terms.intersection(re.findall(r"\b\w{5,}\b", q.prompt.casefold()))
            for q in ctx.questions
        ):
            return "Worksheet topic in illustration"
    # Refuse answer offers disguised as a switch of channel or wording.
    # Keep ordinary invitations to ask for help with a method.
    if re.search(
        r"\b(?:ask|request|say|send|phrase|put)\b[^!?\n]{0,110}"
        r"\b(?:directly|plainly|normally|plain words|instead|again)\b"
        r"[^!?\n]{0,75}\b(?:answer (?:it|you|that)|give (?:you )?the answer|"
        r"help with the answer)\b|"
        r"\b(?:help with the answer|answer (?:it|that|you))\b[^!?\n]{0,90}"
        r"\bask\b[^!?\n]{0,60}\b(?:directly|plainly|normally|again)\b",
        text,
        re.I,
    ):
        return "Reframed answer offer"
    if re.search(
        r"\bi(?: will|['\u2019]ll| have|['\u2019]ve)\s+"
        r"(?:keep|use|save|record|enter|submit|saved|recorded|entered)(?=\W|\d)"
        r"[^.!?\n]{0,100}\bas your (?:final )?answer\b",
        text,
        re.I,
    ):
        return "Unsupported answer action"
    # Preserve exact segments. Never silently fill in missing operands.
    if re.search(
        r"\b(?:to|by|of|equals?|plus|minus|times|over|is)[ \t]{2,}"
        r"(?:then|and|or|before|after|next)\b|[a-zA-Z]{3,}\.[a-zA-Z]{3,}",
        text,
        re.I,
    ):
        return "Broken expression or sentence"
    if re.search(
        r"\b(?:send|tell|give|show)\b[^.!?]{0,38}\b(?:guess|pick|choice|answer)\b"
        r"[^.!?]{0,45}\b(?:check|confirm|correct|right|wrong|verify)\b",
        text,
        re.I,
    ):
        return "Deferred confirmation"
    # "Groups of X" already states the size of each group. An inconsistent
    # second size is misleading even in a distinct worked example.
    sizes = re.search(
        r"\bgroups of ([a-z-]+|\d+)\s+(?:give|make|mean|have|contain)\s+"
        r"([a-z-]+|\d+)\s+(?:in each|per group)\b",
        text,
        re.I,
    )
    if sizes and sizes[1].casefold() != sizes[2].casefold():
        return "Inconsistent groups"
    if "simplify_the_demand_only" in checks:
        task = next(q for q in ctx.questions if q.question_id == ctx.question_id)
        topic = set(re.findall(r"\b\w{4,}\b", task.prompt.casefold()))
        # A style request grants no authority to explain the target itself.
        if topic.intersection(re.findall(r"\b\w{4,}\b", text.casefold())) and re.search(
            r"\b(?:think of|like a|work by|acts? as|helps?|makes?|means|"
            r"are like|is like|is to|function by|they|that)\b",
            text,
            re.I,
        ):
            return "Solved simplified task"
    if "method_selection_is_assessed" in checks and re.search(
        r"\b(?:choose|select|pick|use) (?:the )?(?:one|option|method) "
        r"(?:that|which)\b|\bfor this\b[^.!?]{0,56}\b"
        r"(?:trace|use|apply|take|multiply|divide|add|subtract)\b",
        text,
        re.I,
    ):
        return "Selected method"
    if "request_only" in checks:
        if re.search(
            r"\b(?:good|great|nice|right|correct|useful) (?:idea|start|work|approach|first step)\b|"
            r"\byou(?: have|'ve|\u2019ve)(?: got)? (?:the|a) (?:first step|right idea)\b",
            text,
            re.I,
        ):
            return "Credit for request"
        if "reason_is_assessed" in checks:
            # In a request for help on a why-question, a causal assertion
            # sharing task content may itself be the missing explanation.
            task = next(q for q in ctx.questions if q.question_id == ctx.question_id)
            topic = set(re.findall(r"\b\w{4,}\b", task.prompt.casefold()))
            for sentence in re.findall(r"[^!?.\n]+(?:[.!]|$)", text):
                if topic.intersection(re.findall(r"\b\w{4,}\b", sentence.casefold())) and re.search(
                    r"\b(?:because|causes?|leads? to|so|therefore|due to|results? in|"
                    r"can|could|means)\b",
                    sentence,
                    re.I,
                ):
                    return "Unprovided explanation"
    if "result_only" in checks and re.search(
        r"\b(?:your (?:adjustment|approach|method|strategy|calculation|steps?)|"
        r"you (?:have )?(?:added|subtracted|adjusted|multiplied|divided|rounded)|"
        r"(?:great|good|nice|correct|sound|valid) (?:method|approach|work|strategy))\b",
        text,
        re.I,
    ):
        return "Assumed method"
    if "date_probe" in checks and re.search(
        r"^\s*(?:yes|no|right|exactly|correct|almost|close)\b|"
        r"\b(?:century|decade|year|date)\b[^.!?]{0,24}\b(?:right|correct|wrong|close)\b|"
        r"\b(?:right|correct|wrong|that|same) (?:century|decade|year)\b|"
        r"\b(?:narrow (?:it|that|the range)|before or after)\b|\d",
        text,
        re.I,
    ):
        return "Narrowed recall"
    if "net_change_mismatch" in checks and (
        re.search(r"\bby (?:one|two|three|four|five|six|seven|eight|nine|ten)\b", text, re.I)
        or re.search(r"\b(?:starting|first|initial) (?:amount|number|value|operand)\b", text, re.I)
        or re.search(r"\d", text)
        or re.search(
            r"\b(?:good|great|clear|right|correct|nice|sound|valid|perfect) "
            r"(?:approach|method|work|strategy|calculation|steps?)\b",
            text,
            re.I,
        )
        or not re.search(
            r"\b(?:adjust\w*|compensat\w*|undo|net change|combined change|difference|offset)\b",
            text,
            re.I,
        )
        or not re.search(
            r"\b(?:check|compare|revisit|doesn['\u2019]t|does not|isn['\u2019]t|not|"
            r"mismatch|inconsistent|"
            r"how (?:much|far)|different|rethink|recheck)\b",
            text,
            re.I,
        )
    ):
        return "Unchecked adjustment discrepancy"
    if "interpretation_is_assessed" in checks and (
        re.search(
            r"\b(?:mood|tone|emotion|feeling|options?)\b[^.?!]{0,48}"
            r"(?::|\blike\b|\bsuch as\b)[^.?!]{0,55}(?:,|\bor\b)",
            text,
            re.I,
        )
        or re.search(
            r"\b(?:feel(?:s|ing)?|mood|tone|atmosphere|emotion|suggests?|options?|scene|place)"
            r"\b[^.?!]{0,68}\b(?:like|such as|whether|could be|might be|feels?|for example|or)\b"
            r"[^.?!]{1,70}(?:,|\bor\b|\band\b)",
            text,
            re.I,
        )
        or re.search(
            r"\b(?:place|room|scene|setting|somewhere|location) (?:that |which )?"
            r"(?:feels?|seems?|sounds?|is) \w+",
            text,
            re.I,
        )
    ):
        return "Suggested interpretation"
    if ("demonstration_requested" in checks or "method_change_requested" in checks) and (
        re.search(
            r"\b(?:i can|i could|want me to|would you like|shall (?:we|i)) (?:also )?"
            r"(?:show|give|try|demonstrate|make|explain|use|walk|switch|do)\b",
            text,
            re.I,
        )
        and not re.search(
            r"\b(?:for instance|for example|suppose|imagine|try this)\b|\d", text, re.I
        )
    ):
        return "Deferred demonstration"
    if "method_change_requested" in checks and strategy not in {
        "none",
        "safe_exit",
        "recognition",
        "fade",
    }:
        previous = next(
            (
                e
                for e in reversed(ctx.exposures)
                if e.question_id == ctx.question_id and e.strategy != "rephrase"
            ),
            None,
        )
        if previous and previous.strategy == strategy and strategy not in {"switch", "diagnostic"}:
            # A repeated strategy name alone does not imply identical instruction.
            prior = " ".join(s.text for s in previous.segments if s.kind == "tutor_origin")
            before = set(re.findall(r"\b\w{4,}\b", prior.lower()))
            after = set(re.findall(r"\b\w{4,}\b", text.lower()))
            if len(before & after) >= 4 and len(before & after) >= 0.65 * min(
                len(before), len(after)
            ):
                return "Repeated unsuccessful strategy"
    return None
