"""Regression coverage for release, migration and resource limits at the durable boundary."""

import json
from dataclasses import replace

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from backend.main import create_app
from backend.storage.errors import GenerationConflict, ObjectIntegrityError
from backend.storage.manifests import deserialize_manifest, serialize_manifest
from backend.tests.integration.test_assignment_flow import (
    MUTATION_HEADERS,
    _create_sample,
    _settings,
)
from backend.tests.tutoring.test_engine import activate, turn, worksheet  # noqa: F401
from backend.tests.tutoring.test_semantics import Script, plan, verdict
from backend.tutoring.models import EndSession, TutorTurn


@pytest.mark.parametrize("after_write", [False, True])
async def test_rt01_commit_timeout_recovers_only_durable_release(
    worksheet, monkeypatch, after_write  # noqa: F811
):
    service, cookie, a = worksheet
    engine = service.tutor
    state = await activate(engine, cookie, a)
    aid, qid = a["assignment_id"], state.question_id
    original = service._save
    engine.provider = Script(plan(target_refs=[qid]), verdict(target_refs=[qid]))
    request = turn(state, "Could you help me compare my ideas?")

    def uncertain(observed, updated):
        if updated.tutor.events[-1].status == "committed":
            if after_write:
                original(observed, updated)
            raise TimeoutError
        return original(observed, updated)

    monkeypatch.setattr(service, "_save", uncertain)
    out = await engine.turn(aid, qid, request, cookie)
    assert out.status == "duplicate"
    assert out.reconciliation == ("committed" if after_write else "reserved")
    assert bool(out.receipt) == after_write
    expected = "Compare the dates on two different receipts." if after_write else None
    assert out.released_text == expected
    repeated = await engine.turn(aid, qid, request, cookie)
    assert repeated == out
    assert len(engine.provider.calls) == 2
    t = service.manifests.load(aid).manifest.tutor
    assert len(t.exposures) == int(after_write)
    assert len(t.events) == 1


async def test_rt06_legacy_unknown_roundtrip_old_writer_and_cas(worksheet):  # noqa: F811
    service, cookie, a = worksheet
    before = service.manifests.load(a["assignment_id"])
    m = before.manifest
    old = json.loads(serialize_manifest(m))
    old.pop("tutor")
    old["schema_version"] = 2
    migrated = deserialize_manifest(json.dumps(old).encode())
    assert migrated.tutor.legacy_unknown and not migrated.tutor.exposures
    assert migrated.source == m.source and migrated.questions == m.questions
    assert deserialize_manifest(serialize_manifest(migrated)) == migrated
    old["schema_version"] = 3
    for missing in ({}, {"writer_epoch": 0}, {"writer_epoch": True}):
        old["tutor"] = missing
        with pytest.raises(ObjectIntegrityError):
            deserialize_manifest(json.dumps(old).encode())
    with pytest.raises(ValueError):
        serialize_manifest(m.model_copy(update={"schema_version": 2}))
    await activate(service.tutor, cookie, a)
    with pytest.raises(GenerationConflict):
        service.manifests.compare_and_swap(before, m)
    current = service.manifests.load(a["assignment_id"])
    with pytest.raises(ValueError):
        service.manifests.compare_and_swap(current, m)
    # Even a generation freshly read by a compatibility layer cannot undo old exposure.
    with pytest.raises(ValueError):
        service.manifests.compare_and_swap(replace(current, manifest=migrated), m)


def test_rt07_exhaustion_keeps_exact_approval_available(tmp_path):
    settings = _settings(tmp_path / "objects")
    app = create_app(settings=settings)
    with TestClient(app) as client:
        a = _create_sample(client)
        s = app.state.assignment_service
        aid, qid = a["assignment_id"], a["questions"][0]["question_id"]
        path = f"/api/v2/assignments/{aid}/questions/{qid}"

        def post(operation, **kwargs):
            reply = client.post(f"{path}/{operation}", json=kwargs, headers=MUTATION_HEADERS)
            assert reply.status_code == 200, reply.text
            return reply.json()

        v = a["version"]
        state = post("tutor-context", assignment_version=v, expected_tutor_revision=0)
        scope = dict(context_epoch=state["context_epoch"])
        event = dict(modality="typed", final_text="Hi", assignment_version=v, **scope)
        post("tutor-turns", turn_id="t1", expected_tutor_revision=state["tutor_revision"], **event)
        observed = s.manifests.load(aid)
        m = observed.manifest
        template = m.tutor.events[0]
        history = tuple(
            template.model_copy(
                update=dict(
                    sequence=i, event_id=f"e{i}", turn_id=f"t{i}", release_revision=2 * i + 1
                )
            )
            for i in range(1, 512)
        )
        history = (template, *history[1:])
        t = m.tutor.model_copy(update=dict(events=history, revision=1023))
        assert not t.full
        s.manifests.compare_and_swap(observed, m.model_copy(update={"tutor": t}))
        last = post("tutor-turns", turn_id="t512", expected_tutor_revision=1023, **event)
        assert last["status"] == "released" and not last["generation_available"]
        blocked = post("tutor-turns", turn_id="t513", expected_tutor_revision=1025, **event)
        assert blocked["status"] == "blocked" and blocked["reconciliation"] == "exhausted"
        answer = "No, the mass was not 0.25 kg."
        saved = post(
            "candidates",
            assignment_version=v,
            text=answer,
            origin="student_verbatim",
            interaction={"kind": "direct_typed"},
            **scope,
        )
        c = saved["candidate"]
        candidate = dict(candidate_id=c["candidate_id"], candidate_version=c["candidate_version"])
        review = post("review", assignment_version=saved["version"], **candidate, **scope)
        confirmed = post(
            "confirm",
            assignment_version=review["version"],
            review_token=review["review_token"],
            **candidate,
            **scope,
        )
        assert confirmed["confirmed_answer"]["exact_text"] == answer
        assert len(s.manifests.load(aid).manifest.tutor.events) == 512


def test_rt07_field_limits_and_explicit_end():
    scope = dict(assignment_version=1, context_epoch="ctx")
    for value in ("a" * 8191, "🙂" * 2048, "🙂" * 2048 + "a"):

        def validate(text):
            return TutorTurn(
                **scope, turn_id="a", expected_tutor_revision=1, final_text=text, modality="typed"
            )

        if len(value.encode()) > 8192:
            with pytest.raises(ValidationError):
                validate(value)
        else:
            assert validate(value).final_text == value
    with pytest.raises(ValidationError):
        EndSession(**scope, confirm=1)


@pytest.mark.parametrize(
    ("text", "policy"),
    [
        ("I am 11 years old.", "excluded"),
        ("This is a closed book exam.", "closed"),
    ],
)
def test_rt09_direct_editor_restriction_precedes_new_inference(tmp_path, text, policy):
    app = create_app(settings=_settings(tmp_path / "objects"))
    with TestClient(app) as client:
        a = _create_sample(client)
        base = "/api/v2/assignments/" + a["assignment_id"]
        path = base + "/questions/" + a["questions"][0]["question_id"]
        reply = client.post(
            path + "/candidates",
            json={
                "assignment_version": a["version"],
                "text": text,
                "origin": "student_verbatim",
                "interaction": {"kind": "direct_typed"},
            },
            headers=MUTATION_HEADERS,
        )
        assert reply.status_code == 403
        assert client.get(base + "/tutor-state").json()["policy"] == policy
        assert (
            text
            not in app.state.assignment_service.manifests.load(
                a["assignment_id"]
            ).manifest.model_dump_json()
        )
