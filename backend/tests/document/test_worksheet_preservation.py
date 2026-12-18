"""Migration regressions for printed labels, footers and mixed-size worksheets."""

import io

from pypdf import PdfReader
from reportlab.pdfgen.canvas import Canvas

from backend.document import (
    PreflightLimits,
    QuestionEvidence,
    extract_physical_ir,
    resolve_placement,
)
from backend.document.exporter import ConfirmedAnswerForExport, build_export
from backend.document_execution import ground_questions


def test_reviewed_answers_clear_printed_ink_and_preserve_page_sizes() -> None:
    stream = io.BytesIO()
    pdf = Canvas(stream, pagesize=(612, 792), invariant=1)
    pdf.drawString(52, 740, "Water cycle practice")
    pdf.drawString(52, 660, "1. What is evaporation?")
    pdf.drawString(52, 620, "Answer: " + "_" * 45)
    pdf.showPage()
    pdf.setPageSize((540, 720))
    pdf.drawString(64, 610, "2. Where does water vapor go?")
    pdf.line(64, 570, 404, 570)
    pdf.showPage()
    pdf.drawString(52, 70, "3. Name one producer.")
    pdf.drawString(55, 51, "Page 3")
    pdf.line(52, 30, 352, 30)
    pdf.save()
    source = stream.getvalue()
    ir = extract_physical_ir(source)
    questions = ground_questions(ir, limits=PreflightLimits())
    answers = ("Liquid becomes gas.", "Into the atmosphere.", "Grass.")
    confirmed = []
    for question, answer in zip(questions, answers, strict=True):
        evidence = QuestionEvidence(
            question.question_id,
            question.display_identifier,
            question.prompt_block_ids,
            question.context_block_ids,
        )
        plan = resolve_placement(ir, evidence, answer)
        confirmed.append(
            ConfirmedAnswerForExport(
                question.question_id,
                question.display_identifier,
                question.prompt_block_ids,
                question.context_block_ids,
                answer,
                plan.placement_hash,
            )
        )
    result = build_export(source, ir, "Water cycle practice", confirmed)
    pages = PdfReader(io.BytesIO(result.pdf_bytes)).pages
    originals = PdfReader(io.BytesIO(source)).pages
    for index, original in enumerate(originals):
        assert pages[index].mediabox == original.mediabox
    text = [page.extract_text() for page in pages]
    for answer in answers:
        assert sum(page.count(answer) for page in text) == 1
    assert answers[1] in text[1]
    assert "Page 3" in text[2]
    assert answers[2] not in text[2]
    if answers[0] in text[0]:
        positions = []

        def record(value, _cm, tm, _font, size):
            if answers[0] in value:
                positions.append((tm[5], size))

        pages[0].extract_text(visitor_text=record)
        assert len(positions) == 1
        y, height = positions[0]
        assert 632 < y < 660 - height
