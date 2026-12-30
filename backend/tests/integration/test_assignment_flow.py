"""Exercise the durable typed path through the real API and PDF engine."""

from __future__ import annotations

from io import BytesIO
from pathlib import Path

import pikepdf
import pytest
from fastapi.testclient import TestClient

from backend.config import Settings
from backend.document import extract_physical_ir
from backend.main import create_app
from backend.semantic import FakeSemanticProvider, ProviderResult, SemanticMapper
from backend.semantic.models import (
    SemanticMappingOutput,
    SemanticQuestionOutput,
)
from backend.service import AssignmentApplicationService
from backend.storage import LocalObjectStore

ORIGIN = "http://testserver"
MUTATION_HEADERS = {"Origin": ORIGIN, "Sec-Fetch-Site": "same-origin"}
OWNER_TEST_SECRET = "integration-owner-secret-with-sufficient-entropy"  # noqa: S105
REVIEW_TEST_SECRET = "integration-review-secret-with-sufficient-entropy"  # noqa: S105
SAMPLE_PDF = (
    Path(__file__).resolve().parents[3] / "public" / "fixtures" / "claros-biology-short-answer.pdf"
)


def _settings(storage_root: Path) -> Settings:
    return Settings(
        environment="test",
        storage_backend="local",
        local_storage_path=storage_root,
        public_origin=ORIGIN,
        cookie_secret=OWNER_TEST_SECRET,
        review_token_secret=REVIEW_TEST_SECRET,
        semantic_engine="current",
        realtime_engine="current",
        openai_api_key=None,
    )


def _create_sample(client: TestClient, *, upload: bool = False) -> dict[str, object]:
    response = client.post(
        "/api/v2/assignments",
        data=None if upload else {"sample_id": "biology-short-answer"},
        files={"file": (SAMPLE_PDF.name, SAMPLE_PDF.read_bytes(), "application/pdf")}
        if upload
        else None,
        headers=MUTATION_HEADERS,
    )
    assert response.status_code == 201, response.text
    assert response.headers["etag"] == '"assignment-version-1"'
    assert "HttpOnly" in response.headers["set-cookie"]
    assert "SameSite=lax" in response.headers["set-cookie"]
    payload = response.json()
    assert payload["status"] == "ready"
    assert payload["question_count"] == 3
    setup = client.get(f"/api/v2/assignments/{payload['assignment_id']}/question-setup")
    assert payload["initial_setup"] == setup.json()
    assert payload["initial_setup"]["version"] == payload["version"]
    assert [item["prompt"] for item in payload["questions"]] == [
        "Why do plants need sunlight?",
        "How does sunlight help a plant make food?",
        "How can photosynthesis support other living things?",
    ]
    accepted = client.patch(
        f"/api/v2/assignments/{payload['assignment_id']}/question-setup",
        json={"assignment_version": payload["version"], "operation": {"kind": "accept"}},
        headers=MUTATION_HEADERS,
    )
    assert accepted.status_code == 200, accepted.text
    refreshed = client.get(f"/api/v2/assignments/{payload['assignment_id']}")
    assert refreshed.status_code == 200, refreshed.text
    return refreshed.json()


def test_preview_includes_badge_and_instruction_without_next_question(tmp_path: Path) -> None:
    with TestClient(create_app(settings=_settings(tmp_path / "objects"))) as client:
        sample = _create_sample(client)
        for index, question in enumerate(sample["questions"][:2]):
            response = client.get(
                f"/api/v2/assignments/{sample['assignment_id']}/pages/1/context",
                params={"question_id": question["question_id"]},
            )
            assert response.status_code == 200, response.text
            crop = response.json()["crop"]
            # Measured bounds of the badges, instruction and next badge in the fixture.
            offset = index * 160_000
            assert crop["x_mpt"] <= 36_000
            right = crop["x_mpt"] + crop["width_mpt"]
            assert right >= (290_601, 339_995)[index]
            assert crop["width_mpt"] < 360_000
            assert crop["y_mpt"] <= 211_000 + offset
            assert 248_000 + offset <= crop["y_mpt"] + crop["height_mpt"] < 371_000 + offset


def test_official_sample_reuses_only_the_analysis_across_owners(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    settings = _settings(tmp_path / "objects")
    provider = FakeSemanticProvider(mapping_results=())
    service = AssignmentApplicationService(
        settings=settings,
        store=LocalObjectStore(settings.local_storage_path),
        semantic_mapper=SemanticMapper(provider, "test"),
    )

    async def unexpected_analysis(*args, **kwargs):
        pytest.fail("the official sample should not start a document worker")

    monkeypatch.setattr(service.document_executor, "analyze", unexpected_analysis)
    app = create_app(settings=settings, assignment_service=service)
    with TestClient(app) as client:
        first = _create_sample(client)
    with TestClient(app) as other:
        second = _create_sample(other)
        assert first["assignment_id"] != second["assignment_id"]
        assert other.get(f"/api/v2/assignments/{first['assignment_id']}/source").status_code == 404
        assert first["questions"] == second["questions"]
        assert not provider.mapping_calls
        manifest = service.manifests.load(second["assignment_id"]).manifest
        assert manifest.physical_ir is not None
        assert (
            service.store.read(manifest.physical_ir.key).data
            == extract_physical_ir(SAMPLE_PDF.read_bytes()).canonical_bytes()
        )
        assert [q.instruction for q in manifest.questions] == [
            "Use evidence from the lesson in one or two sentences.",
            "Describe the role of sunlight in your own words.",
            "Give one clear connection to another living thing.",
        ]


def test_clear_draft_binds_the_last_saved_candidate_and_survives_reload(tmp_path: Path) -> None:
    settings = _settings(tmp_path / "objects")
    with TestClient(create_app(settings=settings)) as client:
        worksheet = _create_sample(client)
        base = f"/api/v2/assignments/{worksheet['assignment_id']}"
        qid = worksheet["questions"][0]["question_id"]
        path = f"{base}/questions/{qid}"
        request = {
            "assignment_version": worksheet["version"],
            "text": "The first draft.",
            "origin": "student_verbatim",
            "interaction": {"kind": "direct_typed"},
        }
        saved = client.post(f"{path}/candidates", json=request, headers=MUTATION_HEADERS).json()
        clear = {
            "assignment_version": saved["version"],
            "candidate_id": saved["candidate"]["candidate_id"],
            "candidate_version": saved["candidate"]["candidate_version"],
        }
        for key in ("assignment_version", "candidate_version"):
            stale = {**clear, key: clear[key] + 1}
            result = client.post(f"{path}/clear-draft", json=stale, headers=MUTATION_HEADERS)
            assert result.status_code == 409
        cleared = client.post(f"{path}/clear-draft", json=clear, headers=MUTATION_HEADERS)
        assert cleared.status_code == 200, cleared.text
        assert cleared.json() == {"version": saved["version"] + 1, "question_id": qid}
        reloaded = client.get(base).json()
        assert reloaded["questions"][0]["candidate"] is None
        replacement = {**request, "assignment_version": reloaded["version"], "text": "New draft."}
        response = client.post(f"{path}/candidates", json=replacement, headers=MUTATION_HEADERS)
        assert response.json()["candidate"]["candidate_version"] == clear["candidate_version"] + 1


def test_typed_confirmation_partial_export_and_restart(tmp_path: Path) -> None:
    settings = _settings(tmp_path / "objects")
    first_app = create_app(settings=settings)

    with TestClient(first_app) as client:
        assignment = _create_sample(client)
        assignment_id = str(assignment["assignment_id"])
        question = assignment["questions"][0]
        question_id = str(question["question_id"])

        source = client.get(
            f"/api/v2/assignments/{assignment_id}/source",
            headers={"Range": "bytes=0-31"},
        )
        assert source.status_code == 206
        assert source.headers["content-range"].startswith("bytes 0-31/")
        assert source.content.startswith(b"%PDF-")
        assert len(source.content) == 32

        unsatisfiable = client.get(
            f"/api/v2/assignments/{assignment_id}/source",
            headers={"Range": "bytes=999999999-"},
        )
        assert unsatisfiable.status_code == 416
        assert unsatisfiable.json()["error"]["code"] == "range_not_satisfiable"

        answer_text = "Chlorophyll captures sunlight\u2014turning CO₂ and H₂O into food."
        candidate_response = client.post(
            f"/api/v2/assignments/{assignment_id}/questions/{question_id}/candidates",
            json={
                "assignment_version": assignment["version"],
                "text": answer_text,
                "origin": "student_verbatim",
                "interaction": {"kind": "direct_typed"},
            },
            headers=MUTATION_HEADERS,
        )
        assert candidate_response.status_code == 200, candidate_response.text
        candidate_payload = candidate_response.json()
        assert candidate_payload["candidate"]["text"] == answer_text
        assert candidate_payload["candidate"]["attribution"] == "Your words"

        review_response = client.post(
            f"/api/v2/assignments/{assignment_id}/questions/{question_id}/review",
            json={
                "assignment_version": candidate_payload["version"],
                "candidate_id": candidate_payload["candidate"]["candidate_id"],
                "candidate_version": candidate_payload["candidate"]["candidate_version"],
            },
            headers=MUTATION_HEADERS,
        )
        assert review_response.status_code == 200, review_response.text
        review = review_response.json()
        assert review["candidate"]["text"] == answer_text
        assert review["placement"] in {"inline", "appendix"}

        confirm_body = {
            "assignment_version": review["version"],
            "review_token": review["review_token"],
            "candidate_id": review["candidate"]["candidate_id"],
            "candidate_version": review["candidate"]["candidate_version"],
        }
        confirmation_response = client.post(
            f"/api/v2/assignments/{assignment_id}/questions/{question_id}/confirm",
            json=confirm_body,
            headers=MUTATION_HEADERS,
        )
        assert confirmation_response.status_code == 200, confirmation_response.text
        confirmation = confirmation_response.json()
        assert confirmation["confirmed_answer"]["exact_text"] == answer_text
        assert confirmation["replayed"] is False

        replay_response = client.post(
            f"/api/v2/assignments/{assignment_id}/questions/{question_id}/confirm",
            json=confirm_body,
            headers=MUTATION_HEADERS,
        )
        assert replay_response.status_code == 200, replay_response.text
        assert replay_response.json()["replayed"] is True
        assert replay_response.json()["confirmation_id"] == confirmation["confirmation_id"]

        owner_cookie = client.cookies.get(settings.owner_cookie_name)
        assert owner_cookie is not None

    restarted_app = create_app(settings=settings)
    with TestClient(restarted_app) as restarted:
        restarted.cookies.set(settings.owner_cookie_name, owner_cookie)
        restored_response = restarted.get(f"/api/v2/assignments/{assignment_id}")
        assert restored_response.status_code == 200, restored_response.text
        restored = restored_response.json()
        assert restored["questions"][0]["confirmed_answer"]["exact_text"] == answer_text

        export_response = restarted.post(
            f"/api/v2/assignments/{assignment_id}/exports",
            json={
                "assignment_version": restored["version"],
                "idempotency_key": "integration-export-key-0001",
            },
            headers=MUTATION_HEADERS,
        )
        assert export_response.status_code == 201, export_response.text
        exported = export_response.json()
        assert exported["status"] == "complete"
        assert exported["download_url"]

        replay_export = restarted.post(
            f"/api/v2/assignments/{assignment_id}/exports",
            json={
                "assignment_version": restored["version"],
                "idempotency_key": "integration-export-key-0001",
            },
            headers=MUTATION_HEADERS,
        )
        assert replay_export.status_code == 200, replay_export.text
        assert replay_export.json()["export_id"] == exported["export_id"]

        download = restarted.get(exported["download_url"])
        assert download.status_code == 200
        assert download.content.startswith(b"%PDF-")
        with pikepdf.open(BytesIO(download.content)):
            pass

        refreshed = restarted.get(f"/api/v2/assignments/{assignment_id}").json()
        assert sum(item["confirmed_answer"] is not None for item in refreshed["questions"]) == 1


def test_owner_and_browser_boundaries_are_fail_closed(tmp_path: Path) -> None:
    settings = _settings(tmp_path / "objects")
    app = create_app(settings=settings)
    with TestClient(app) as owner:
        assignment = _create_sample(owner)
        assignment_id = assignment["assignment_id"]

        with TestClient(app) as stranger:
            denied = stranger.get(f"/api/v2/assignments/{assignment_id}")
            assert denied.status_code == 404
            assert denied.json() == {
                "error": {
                    "code": "assignment_not_found",
                    "message": "This worksheet session is no longer available.",
                    "recoverable": False,
                }
            }

        blocked = owner.post(
            f"/api/v2/assignments/{assignment_id}/exports",
            json={
                "assignment_version": assignment["version"],
                "idempotency_key": "cross-site-export-key-0001",
            },
            headers={"Origin": "https://attacker.example", "Sec-Fetch-Site": "cross-site"},
        )
        assert blocked.status_code == 403
        assert blocked.json()["error"]["code"] == "origin_forbidden"


def test_stale_mutation_returns_current_version(tmp_path: Path) -> None:
    settings = _settings(tmp_path / "objects")
    with TestClient(create_app(settings=settings)) as client:
        assignment = _create_sample(client)
        assignment_id = assignment["assignment_id"]
        question_id = assignment["questions"][0]["question_id"]
        first = client.post(
            f"/api/v2/assignments/{assignment_id}/questions/{question_id}/candidates",
            json={
                "assignment_version": assignment["version"],
                "text": "First exact answer.",
                "origin": "student_verbatim",
                "interaction": {"kind": "direct_typed"},
            },
            headers=MUTATION_HEADERS,
        )
        assert first.status_code == 200

        stale = client.post(
            f"/api/v2/assignments/{assignment_id}/questions/{question_id}/candidates",
            json={
                "assignment_version": assignment["version"],
                "text": "A stale overwrite.",
                "origin": "student_verbatim",
                "interaction": {"kind": "direct_typed"},
            },
            headers=MUTATION_HEADERS,
        )
        assert stale.status_code == 409
        assert stale.json()["error"]["code"] == "assignment_version_conflict"
        assert stale.json()["version"] == first.json()["version"]


def test_recorded_semantic_mapping_supports_both_typed_paths_rephrase_and_export(
    tmp_path: Path,
) -> None:
    source = SAMPLE_PDF.read_bytes()
    physical_ir = extract_physical_ir(source)

    def block_id(exact_text: str) -> str:
        return next(
            block.id
            for page in physical_ir.pages
            for block in page.blocks
            if block.text == exact_text
        )

    mapping = SemanticMappingOutput(
        document_id=physical_ir.document_id,
        complete=True,
        questions=(
            SemanticQuestionOutput(
                question_key="q_001",
                prompt_block_ids=(block_id("Why do plants need sunlight?"),),
                context_block_ids=(
                    block_id("Use evidence from the lesson in one or two sentences."),
                ),
                question_type="short_answer",
                grounding="grounded",
                visual_context_dependency=False,
            ),
            SemanticQuestionOutput(
                question_key="q_002",
                prompt_block_ids=(block_id("How does sunlight help a plant make food?"),),
                context_block_ids=(block_id("Describe the role of sunlight in your own words."),),
                question_type="short_answer",
                grounding="grounded",
                visual_context_dependency=False,
            ),
            SemanticQuestionOutput(
                question_key="q_003",
                prompt_block_ids=(block_id("How can photosynthesis support other living things?"),),
                context_block_ids=(block_id("Give one clear connection to another living thing."),),
                question_type="short_answer",
                grounding="grounded",
                visual_context_dependency=False,
            ),
        ),
    )
    from backend.tests.tutoring.test_semantics import Script, plan, verdict

    provider = FakeSemanticProvider(mapping_results=(ProviderResult(parsed=mapping),))
    tutor = Script(
        plan(
            "Compare both versions.",
            action="rephrase_proposal",
            target_refs=["q_001"],
            candidate_proposal={"kind": "rephrase", "text": "Plants need sunlight to make food!"},
        ),
        verdict(target_refs=["q_001"]),
        plan("Compare a different pair of examples.", target_refs=["q_002"]),
        verdict(target_refs=["q_002"]),
    )
    settings = _settings(tmp_path / "semantic-objects")
    service = AssignmentApplicationService(
        settings=settings,
        store=LocalObjectStore(settings.local_storage_path),
        semantic_mapper=SemanticMapper(provider, "gpt-5.6-luna"),
        tutor_provider=tutor,
    )

    with TestClient(create_app(settings=settings, assignment_service=service)) as client:
        assignment = _create_sample(client, upload=True)
        assignment_id = str(assignment["assignment_id"])
        first_question = assignment["questions"][0]
        second_question = assignment["questions"][1]
        assert [question["question_id"] for question in assignment["questions"]] == [
            "q_001",
            "q_002",
            "q_003",
        ]
        assert provider.mapping_calls[0][0] == "gpt-5.6-luna"
        assert all(
            set(block.model_dump())
            == {"id", "exact_text", "kind", "page_number", "reading_order", "relation_hints"}
            for block in provider.mapping_calls[0][1].blocks
        )

        direct = client.post(
            f"/api/v2/assignments/{assignment_id}/questions/q_001/candidates",
            json={
                "assignment_version": assignment["version"],
                "text": "Plants need sunlight to make food.",
                "origin": "student_verbatim",
                "interaction": {"kind": "direct_typed"},
            },
            headers=MUTATION_HEADERS,
        )
        assert direct.status_code == 200, direct.text
        direct_payload = direct.json()
        rephrase = client.post(
            f"/api/v2/assignments/{assignment_id}/questions/q_001/rephrase",
            json={
                "assignment_version": direct_payload["version"],
                "candidate_id": direct_payload["candidate"]["candidate_id"],
                "candidate_version": direct_payload["candidate"]["candidate_version"],
            },
            headers=MUTATION_HEADERS,
        )
        assert rephrase.status_code == 410
        assert not provider.rephrase_calls
        base = f"/api/v2/assignments/{assignment_id}"

        def activate(qid):
            state = client.get(base + "/tutor-state").json()
            response = client.post(
                f"{base}/questions/{qid}/tutor-context",
                json={
                    "expected_tutor_revision": state["tutor_revision"],
                    "assignment_version": state["assignment_version"],
                },
                headers=MUTATION_HEADERS,
            )
            assert response.status_code == 200, response.text
            return response.json()

        def turn(qid, state, tid, text, intent):
            response = client.post(
                f"{base}/questions/{qid}/tutor-turns",
                json={
                    "context_epoch": state["context_epoch"],
                    "expected_tutor_revision": state["tutor_revision"],
                    "assignment_version": state["assignment_version"],
                    "turn_id": tid,
                    "modality": "typed",
                    "final_text": text,
                    "explicit_intent": intent,
                },
                headers=MUTATION_HEADERS,
            )
            assert response.status_code == 200, response.text
            return response.json()

        first = activate("q_001")
        comparison = turn("q_001", first, "wording", "Make it clearer", "rephrase")["rephrase"]
        assert comparison is not None
        assert comparison["suggestion"]["text"] == "Plants need sunlight to make food!"
        assert comparison["original"]["text"] == "Plants need sunlight to make food."
        assert comparison["suggestion"]["attribution"] == "Suggested wording"
        assert comparison["selected_candidate_id"] is None
        persisted = service.manifests.load(assignment_id).manifest.questions[0]
        assert persisted.current_candidate is not None
        assert persisted.current_candidate.exact_text == comparison["original"]["text"]

        selected = client.post(
            f"/api/v2/assignments/{assignment_id}/questions/q_001/candidates",
            json={
                "assignment_version": comparison["version"],
                "context_epoch": first["context_epoch"],
                "text": comparison["suggestion"]["text"],
                "origin": "claros_rephrase",
                "interaction": {
                    "kind": "selected_rephrase",
                    "rephrase_id": comparison["rephrase_id"],
                    "suggestion_candidate_id": comparison["suggestion"]["candidate_id"],
                },
            },
            headers=MUTATION_HEADERS,
        )
        assert selected.status_code == 200, selected.text
        selected_payload = selected.json()

        guided = client.post(
            f"/api/v2/assignments/{assignment_id}/questions/q_002/candidates",
            json={
                "assignment_version": selected_payload["version"],
                "text": "Sunlight provides the energy a plant uses to make food.",
                "origin": "student_after_guidance",
                "interaction": {
                    "kind": "guided_final",
                    "realtime_session_id": "rt_recorded_typed",
                    "source_turn_ids": ["turn_1", "turn_2"],
                    "input": "typed",
                },
            },
            headers=MUTATION_HEADERS,
        )
        assert guided.status_code == 409
        second = activate("q_002")
        helped = turn("q_002", second, "help", "Can you give an example?", "help")
        assert helped["status"] == "released"
        composed = turn(
            "q_002",
            helped,
            "compose",
            "Sunlight provides the energy a plant uses to make food.",
            "compose",
        )
        version = composed["assignment_version"]
        confirmed = []
        for question, candidate in (
            (first_question, selected_payload["candidate"]),
            (second_question, composed["candidate"]),
        ):
            epoch = activate(question["question_id"])["context_epoch"]
            review = client.post(
                f"/api/v2/assignments/{assignment_id}/questions/{question['question_id']}/review",
                json={
                    "assignment_version": version,
                    "context_epoch": epoch,
                    "candidate_id": candidate["candidate_id"],
                    "candidate_version": candidate["candidate_version"],
                },
                headers=MUTATION_HEADERS,
            )
            assert review.status_code == 200, review.text
            review_payload = review.json()
            confirmation = client.post(
                f"/api/v2/assignments/{assignment_id}/questions/{question['question_id']}/confirm",
                json={
                    "assignment_version": review_payload["version"],
                    "context_epoch": epoch,
                    "review_token": review_payload["review_token"],
                    "candidate_id": candidate["candidate_id"],
                    "candidate_version": candidate["candidate_version"],
                },
                headers=MUTATION_HEADERS,
            )
            assert confirmation.status_code == 200, confirmation.text
            version = confirmation.json()["version"]
            confirmed.append(confirmation.json()["confirmed_answer"])

        exported = client.post(
            f"/api/v2/assignments/{assignment_id}/exports",
            json={
                "assignment_version": version,
                "idempotency_key": "semantic-recorded-export-0001",
                "context_epoch": epoch,
            },
            headers=MUTATION_HEADERS,
        )
        assert exported.status_code == 201, exported.text
        download = client.get(exported.json()["download_url"])
        with pikepdf.open(BytesIO(download.content)):
            pass
        assert [answer["origin"] for answer in confirmed] == [
            "claros_rephrase",
            "student_after_guidance",
        ]
        assert len(provider.mapping_calls) == 1
        assert not provider.rephrase_calls
        assert [stage for stage, _ in tutor.calls] == ["planner", "assessor", "planner", "assessor"]


@pytest.mark.parametrize("outage", [ConnectionError(), TimeoutError()])
def test_semantic_outage_recovers_grounded_questions_for_typed_answers(
    tmp_path: Path, outage: Exception
) -> None:
    provider = FakeSemanticProvider(mapping_results=(outage,))
    settings = _settings(tmp_path / "offline-objects")
    service = AssignmentApplicationService(
        settings=settings,
        store=LocalObjectStore(settings.local_storage_path),
        semantic_mapper=SemanticMapper(provider, "test"),
    )
    with TestClient(create_app(settings=settings, assignment_service=service)) as client:
        assignment = _create_sample(client, upload=True)
        question_id = assignment["questions"][0]["question_id"]
        candidate = client.post(
            f"/api/v2/assignments/{assignment['assignment_id']}/questions/{question_id}/candidates",
            json={
                "assignment_version": assignment["version"],
                "origin": "student_verbatim",
                "interaction": {"kind": "direct_typed"},
                "text": "Plants use sunlight to make food.",
            },
            headers=MUTATION_HEADERS,
        )
        assert candidate.status_code == 200
        assert len(provider.mapping_calls) == 1


@pytest.mark.parametrize(
    ("result", "code"),
    [
        (ProviderResult(refused=True), "semantic_refused"),
        (ProviderResult(output_text="{"), "semantic_malformed"),
        (ProviderResult(incomplete=True), "semantic_malformed"),
    ],
)
def test_invalid_semantic_responses_cannot_trigger_offline_grounding(
    tmp_path: Path, result: ProviderResult, code: str
) -> None:
    settings = _settings(tmp_path / "rejection-objects")
    service = AssignmentApplicationService(
        settings=settings,
        store=LocalObjectStore(settings.local_storage_path),
        semantic_mapper=SemanticMapper(FakeSemanticProvider(mapping_results=(result,)), "test"),
    )
    with TestClient(create_app(settings=settings, assignment_service=service)) as client:
        response = client.post(
            "/api/v2/assignments",
            files={"file": (SAMPLE_PDF.name, SAMPLE_PDF.read_bytes(), "application/pdf")},
            headers=MUTATION_HEADERS,
        )
    payload = response.json()
    assert payload["status"] == "analysis_failed"
    assert payload["warnings"][0]["code"] == code
    assert payload["questions"] == []


def test_semantic_provider_failure_preserves_safe_assignment_state_and_logs(
    tmp_path: Path,
    caplog,
) -> None:
    private_detail = "private worksheet answer from provider payload"
    provider = FakeSemanticProvider(mapping_results=(RuntimeError(private_detail),))
    settings = _settings(tmp_path / "semantic-failure-objects")
    service = AssignmentApplicationService(
        settings=settings,
        store=LocalObjectStore(settings.local_storage_path),
        semantic_mapper=SemanticMapper(provider, "gpt-5.6-luna"),
    )

    with TestClient(create_app(settings=settings, assignment_service=service)) as client:
        response = client.post(
            "/api/v2/assignments",
            files={"file": (SAMPLE_PDF.name, SAMPLE_PDF.read_bytes(), "application/pdf")},
            headers=MUTATION_HEADERS,
        )

    assert response.status_code == 201
    payload = response.json()
    assert payload["status"] == "analysis_failed"
    assert payload["warnings"] == [
        {
            "code": "semantic_provider_unavailable",
            "message": "Worksheet checking is temporarily unavailable. Try the same PDF later.",
        }
    ]
    persisted = service.manifests.load(payload["assignment_id"]).manifest
    assert persisted.questions == ()
    assert persisted.physical_ir is None
    assert service.store.read(persisted.source.key).data.startswith(b"%PDF-")
    assert private_detail not in response.text
    assert private_detail not in caplog.text
