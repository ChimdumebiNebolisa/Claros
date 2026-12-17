"""Response types that cannot be represented by a short written answer."""

import re

_CHOICE = re.compile(
    r"\b(?:multiple[- ]choice|true\s*(?:or|/)\s*false|"
    r"(?:select|choose|circle|check)\s+"
    r"(?:one(?=\s*[:.?!]|$)|all that apply|the (?:best|correct) answer))\b",
    re.IGNORECASE | re.MULTILINE,
)
_OPTION = re.compile(r"(?:^|\s)\(?([A-D])[.)]\s+")
_LONG_OR_GRAPHICAL = re.compile(
    r"\b(?:write|compose|draft)\b[^\n.?!]{0,60}\b(?:essay|paragraphs)\b|"
    r"(?:^|[.:)\u2014?!])\s*(?:please\s+)?(?:sketch|illustrate|draw)\s+"
    r"(?!(?:a |the )?(?:conclusions?|inferences?)\b)",
    re.IGNORECASE | re.MULTILINE,
)


def unsupported_question_type(text: str) -> bool:
    """Check explicit directions, including options printed on separate lines."""
    return bool(
        _CHOICE.search(text)
        or _LONG_OR_GRAPHICAL.search(text)
        or len(set(_OPTION.findall(text))) >= 2
    )
