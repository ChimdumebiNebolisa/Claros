from __future__ import annotations

from dataclasses import replace
from io import BytesIO
from pathlib import Path
from unittest.mock import patch

import pytest
from pydantic import ValidationError
from pypdf import PdfReader

from backend.config import Settings
from backend.document import (
    ConfirmedAnswerForExport,
    DocumentEngineError,
    QuestionEvidence,
    extract_physical_ir,
    resolve_placement,
)
from backend.document_execution import DocumentExecutionTimeout, DocumentProcessExecutor
from backend.openpdf import (
    OpenPdfConfigurationError,
    OpenPdfRuntime,
    OpenPdfWorkerExportEngine,
)
from backend.service import build_assignment_service
from backend.tests.document.factories import widget_worksheet_pdf, worksheet_pdf


def test_timeout_signals_worker_once_even_if_exit_is_delayed(tmp_path: Path) -> None:
    engine = OpenPdfWorkerExportEngine()
    with (
        patch("backend.openpdf.adapter.subprocess.Popen") as popen,
        patch("backend.openpdf.adapter._process_rss", return_value=None),
        patch("backend.openpdf.adapter._kill_process") as kill,
    ):
        process = popen.return_value
        process.poll.return_value = None
        with pytest.raises(DocumentExecutionTimeout):
            engine._run_blocking("openpdf", ("java",), tmp_path, timeout_seconds=0)

        kill.assert_called_once_with(process)
        process.wait.assert_called_once()
        assert engine.active_process_count == 0


def _settings(tmp_path: Path, **overrides: object) -> Settings:
    values: dict[str, object] = {
        "environment": "test",
        "storage_backend": "local",
        "local_storage_path": tmp_path / "objects",
        "semantic_engine": "current",
        "realtime_engine": "current",
        "openai_api_key": None,
    }
    values.update(overrides)
    return Settings(**values)


def _answer(text: str = "office official efficient file first affinity different"):
    source = worksheet_pdf()
    physical_ir = extract_physical_ir(source)
    prompt = next(
        block
        for block in physical_ir.pages[0].blocks
        if block.kind == "text" and block.text and block.text.endswith("?")
    )
    evidence = QuestionEvidence("question-test-1", "Question 1", (prompt.id,))
    plan = resolve_placement(physical_ir, evidence, text)
    return (
        source,
        physical_ir,
        ConfirmedAnswerForExport(
            evidence.question_id,
            evidence.display_identifier,
            evidence.prompt_block_ids,
            (),
            text,
            plan.placement_hash,
        ),
    )


def test_current_engine_remains_the_default_without_openpdf_fallback(tmp_path: Path) -> None:
    settings = _settings(
        tmp_path,
        openpdf_jar_path=tmp_path / "missing.jar",
        openpdf_qpdf_path=tmp_path / "missing-qpdf",
        openpdf_java_command="missing-java",
    )

    service = build_assignment_service(settings)

    assert settings.pdf_engine == "current"
    assert isinstance(service.document_executor, DocumentProcessExecutor)
    assert service.semantic_mapper is None


def test_application_factory_selects_configured_semantic_model(tmp_path: Path) -> None:
    service = build_assignment_service(
        _settings(
            tmp_path,
            semantic_engine="openai",
            semantic_model="gpt-5.6-terra",
            semantic_timeout_seconds=19,
            semantic_max_output_tokens=4_096,
            openai_api_key="test-key-not-used",
        )
    )

    assert service.semantic_mapper is not None
    assert service.semantic_mapper.model == "gpt-5.6-terra"
    assert service.semantic_mapper.timeout_seconds == 19


def test_semantic_selection_requires_key_and_supported_model(tmp_path: Path) -> None:
    with pytest.raises(ValidationError, match="CLAROS_OPENAI_API_KEY"):
        _settings(tmp_path, semantic_engine="openai", openai_api_key=None)
    with pytest.raises(ValidationError):
        _settings(
            tmp_path,
            semantic_engine="openai",
            semantic_model="gpt-unmeasured",
            openai_api_key="test-key-not-used",
        )


def test_openpdf_startup_probes_use_restricted_environment(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    jar, java, qpdf = (tmp_path / name for name in ("worker.jar", "java", "qpdf"))
    for path in (jar, java, qpdf):
        path.touch()
    monkeypatch.setenv("CLAROS_PROBE_SENTINEL", "private")
    monkeypatch.setenv("JAVA_TOOL_OPTIONS", "-Dprobe=private")
    engine = OpenPdfWorkerExportEngine(
        runtime=OpenPdfRuntime(jar_path=jar, java_command=str(java), qpdf_path=qpdf)
    )

    with patch("backend.openpdf.adapter.subprocess.run") as run:
        run.return_value.returncode = 0
        run.return_value.stdout = b'openjdk version "21"'
        engine.verify_runtime()

    assert [call.args[0][1] for call in run.call_args_list] == ["-version", "--version"]
    for call in run.call_args_list:
        env = call.kwargs["env"]
        assert env["NO_PROXY"] == "*"
        assert "CLAROS_PROBE_SENTINEL" not in env
        assert "JAVA_TOOL_OPTIONS" not in env


def test_application_factory_selects_the_real_openpdf_engine(
    tmp_path: Path,
    openpdf_worker_jar: Path,
    qpdf_executable: Path,
) -> None:
    service = build_assignment_service(
        _settings(
            tmp_path,
            pdf_engine="openpdf",
            openpdf_jar_path=openpdf_worker_jar,
            openpdf_qpdf_path=qpdf_executable,
        )
    )

    assert isinstance(service.document_executor, OpenPdfWorkerExportEngine)
    assert service.document_executor.engine_name == "openpdf"


@pytest.mark.anyio
async def test_openpdf_accepts_multiblock_source_question_newlines(
    tmp_path: Path,
    openpdf_worker_jar: Path,
    qpdf_executable: Path,
) -> None:
    source = worksheet_pdf(answer_regions="none")
    physical_ir = extract_physical_ir(source)
    prompts = tuple(
        block
        for block in physical_ir.pages[0].blocks
        if block.kind == "text" and block.text and block.text.endswith("?")
    )
    evidence = QuestionEvidence(
        "question-test-multiblock",
        "Question 1",
        (prompts[0].id, prompts[1].id),
    )
    text = "Plants use light energy to make food."
    plan = resolve_placement(physical_ir, evidence, text, force_appendix=True)
    answer = ConfirmedAnswerForExport(
        evidence.question_id,
        evidence.display_identifier,
        evidence.prompt_block_ids,
        (),
        text,
        plan.placement_hash,
    )
    engine = OpenPdfWorkerExportEngine(
        runtime=OpenPdfRuntime(
            jar_path=openpdf_worker_jar,
            qpdf_path=qpdf_executable,
            work_root=tmp_path,
        )
    )

    rendered = await engine.export(
        source,
        physical_ir,
        "Worksheet",
        (answer,),
        timeout_seconds=30,
    )

    assert rendered.pdf_bytes.startswith(b"%PDF-")


def test_pdf_engine_setting_rejects_unknown_values() -> None:
    with pytest.raises(ValidationError):
        Settings(environment="test", pdf_engine="automatic")


@pytest.mark.anyio
async def test_real_openpdf_preserves_blank_lines_and_avoids_widget_overlays(
    tmp_path: Path, openpdf_worker_jar: Path, qpdf_executable: Path
) -> None:
    engine = OpenPdfWorkerExportEngine(
        runtime=OpenPdfRuntime(
            jar_path=openpdf_worker_jar, qpdf_path=qpdf_executable, work_root=tmp_path
        )
    )
    source, ir, inline = _answer("Alpha\r\n\nBeta")
    result = await engine.export(source, ir, "Worksheet", (inline,), timeout_seconds=30)
    page = PdfReader(BytesIO(result.pdf_bytes)).pages[0]
    assert "Alpha" in page.extract_text() and "Beta" in page.extract_text()

    source = widget_worksheet_pdf()
    ir = extract_physical_ir(source)
    evidence = QuestionEvidence("q1", "1", (ir.pages[0].blocks[0].id,))
    text = "  Alpha   beta\n\n\n\n" + "W" * 110
    plan = resolve_placement(ir, evidence, text)
    assert plan.outcome == "appendix"
    answer = ConfirmedAnswerForExport(
        "q1", "1", evidence.prompt_block_ids, (), text, plan.placement_hash
    )
    result = await engine.export(source, ir, "Homework 🌱", (answer,), timeout_seconds=30)
    pdf = PdfReader(BytesIO(result.pdf_bytes))
    assert "answer" in (pdf.get_fields() or {})
    assert len(pdf.pages) == 2
    attached = pdf.pages[-1].extract_text().replace("\n", "")
    assert "Alpha   beta" in attached and "W" * 110 in attached


@pytest.mark.parametrize(
    ("override", "message"),
    (
        ({"openpdf_jar_path": "missing.jar"}, "worker artifact"),
        ({"openpdf_qpdf_path": "missing-qpdf"}, "qpdf executable"),
        ({"openpdf_java_command": "missing-java-command"}, "Java 21"),
        ({"openpdf_font_root": "missing-fonts"}, "approved PDF font"),
    ),
)
def test_openpdf_selection_fails_startup_with_clear_dependency_diagnostics(
    tmp_path: Path,
    openpdf_worker_jar: Path,
    qpdf_executable: Path,
    override: dict[str, str],
    message: str,
) -> None:
    values: dict[str, object] = {
        "pdf_engine": "openpdf",
        "openpdf_jar_path": openpdf_worker_jar,
        "openpdf_qpdf_path": qpdf_executable,
    }
    values.update(
        {
            key: tmp_path / value if "command" not in key else value
            for key, value in override.items()
        }
    )

    with pytest.raises(OpenPdfConfigurationError, match=message):
        build_assignment_service(_settings(tmp_path, **values))


@pytest.mark.anyio
async def test_source_placement_and_unsupported_input_fail_closed_before_worker_launch(
    tmp_path: Path,
) -> None:
    source, physical_ir, answer = _answer()
    engine = OpenPdfWorkerExportEngine(runtime=OpenPdfRuntime(work_root=tmp_path))
    cases = (
        (source + b"\n", physical_ir, answer, "stale_source"),
        (
            source,
            physical_ir,
            replace(answer, reviewed_placement_hash="0" * 64),
            "placement_changed",
        ),
        (source, physical_ir, replace(answer, exact_text="مرحبا"), "unsupported_rtl"),
        (source, physical_ir, replace(answer, exact_text="😀"), "unsupported_glyph"),
    )

    for source_value, ir_value, answer_value, code in cases:
        with pytest.raises(DocumentEngineError) as raised:
            await engine.export(
                source_value,
                ir_value,
                "Worksheet",
                (answer_value,),
                timeout_seconds=5,
            )
        assert raised.value.code == code
