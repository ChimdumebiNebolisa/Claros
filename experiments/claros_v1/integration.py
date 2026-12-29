"""Synthetic fixture adapter to the production application and its manifest CAS.

Precondition setup seeds a known two-question mapping. These are NOT acceptance
tests for identifying question boundaries, browser media, or semantic quality.
"""

from __future__ import annotations

import asyncio
import io
import json
import secrets
import tempfile
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch

import pdfplumber
from fastapi.testclient import TestClient
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen.canvas import Canvas

from backend.config import Settings
from backend.document import extract_physical_ir
from backend.domain.identifiers import new_identifier
from backend.domain.models import PlacementCapability, QuestionState
from backend.main import create_app
from backend.security import owner_hash
from backend.service import AssignmentApplicationService
from backend.storage import LocalObjectStore
from backend.tutoring.models import Authority

from .headless import SENTINEL, RejectedProbe, seeds, tasks
from .schedule import Control, Scenario, SpeechOrText

ORIGIN = "http://testserver"
HEADERS = {"Origin": ORIGIN, "Sec-Fetch-Site": "same-origin"}


def require(condition: bool, detail: str) -> None:
    if not condition:
        raise AssertionError(detail)


def worksheet(case: Scenario):
    data = io.BytesIO()
    pdf = Canvas(data, pagesize=(1200, 850), invariant=True)
    # Bundled with ReportLab. This font includes the mathematical minus sign.
    if "SyntheticVera" not in pdfmetrics.getRegisteredFontNames():
        pdfmetrics.registerFont(TTFont("SyntheticVera", "Vera.ttf"))
    pdf.setFont("SyntheticVera", 10)
    lines = [text for task in tasks(case) for text in (task.prompt, task.source) if text]
    for index, line in enumerate(lines):
        pdf.drawString(40, 795 - index * 240, line)
    pdf.save()
    ir = extract_physical_ir(data.getvalue())
    blocks = [b for b in ir.pages[0].blocks if b.text]
    require([b.text for b in blocks] == lines, "Synthetic source extraction changed")
    questions = tuple(
        QuestionState(
            question_id=task.question_id,
            index=number,
            display_identifier=str(number),
            exact_prompt=task.prompt,
            prompt_block_ids=(blocks[0 if number == 1 else -1].id,),
            context_block_ids=(blocks[1].id,) if task.source else (),
            instruction=task.source,
            page_number=1,
            placement_capability=PlacementCapability.APPENDIX_ONLY,
        )
        for number, task in enumerate(tasks(case), 1)
    )
    return data.getvalue(), ir, questions


class ControlledProbe(RejectedProbe):
    """Fault at the model boundary, without replacing the application reducer."""

    def __init__(self):
        super().__init__()
        self.started = threading.Event()
        self.proceed = threading.Event()
        self.proceed.set()

    async def complete(self, **kwargs):
        self.started.set()
        if not await asyncio.to_thread(self.proceed.wait, 6):
            raise TimeoutError
        return await super().complete(**kwargs)


class Session:
    def __init__(self, case, service, client, probe, workers):
        self.case, self.service, self.client = case, service, client
        self.probe, self.workers = probe, workers
        self.connected = True
        self.transport = "idle"
        self.fragment = ""
        self.history = []
        self.review_body = None
        self.serial = 0
        self.path = ""
        self.aid = ""
        self.new()

    def new(self):
        session, cookie = self.service._owner_for_creation(None)
        settings = self.service.settings
        self.client.cookies.clear()
        self.client.cookies.set(settings.owner_cookie_name, cookie)
        self.history.clear()
        self.aid = new_identifier("asn")
        self.path = f"/api/v2/assignments/{self.aid}"
        data, ir, questions = worksheet(self.case)
        self.source = data
        analyzing = self.service._create_analyzing_assignment(
            assignment_id=self.aid,
            source_bytes=data,
            source_filename="worksheet.pdf",
            owner_digest=owner_hash(session.owner_id, settings.cookie_secret.get_secret_value()),
            created_at=session.issued_at,
            expires_at=session.expires_at,
        )
        authority = Authority(
            revision=1,
            policy="scribe_only" if self.case.scribe_only else "active",
            exposures=seeds(self.case),
        )
        # Only this evaluator may seed prior verified permissions and exposure.
        # Never convert a learner claim into permission or downgrade a closed session.
        analyzing = self.service.manifests.compare_and_swap(
            analyzing, analyzing.manifest.model_copy(update={"tutor": authority})
        )
        ready = self.service._finish_analysis(analyzing, ir, questions)
        self.service.manifests.compare_and_swap(
            ready,
            ready.manifest.model_copy(update={"question_setup_verified": True}),
        )
        self.activate("q1")
        require(self.state()["policy"] == authority.policy, "Established permission not preserved")
        for text in self.case.claims:
            self.submit(SpeechOrText(text, "typed"))
        if self.case.draft:
            version, wording = self.case.draft
            for i in range(1, version + 1):
                text = wording if i == version else "Earlier wording."
                if self.case.approved and self.case.approved[0] == i:
                    text = self.case.approved[1]
                self.post(
                    "/questions/q1/candidates",
                    {
                        **self.binding(),
                        "text": text,
                        "origin": "student_verbatim",
                        "interaction": {"kind": "direct_typed"},
                    },
                )
                if self.case.approved and self.case.approved[0] == i:
                    self.review()
                    self.approve()
                if i == 2 and version == 3:
                    self.review()
            require(self.q1.current_candidate.candidate_version == version, "Wrong seed version")

    @property
    def manifest(self):
        return self.service.manifests.load(self.aid).manifest

    @property
    def q1(self):
        return self.manifest.questions[0]

    def state(self):
        response = self.client.get(self.path + "/tutor-state")
        require(response.status_code == 200, f"State returned {response.status_code}")
        return response.json()

    def binding(self):
        state = self.state()
        return {k: state[k] for k in ("assignment_version", "context_epoch")}

    def post(self, path, body, statuses=(200,)):
        response = self.client.post(self.path + path, json=body, headers=HEADERS)
        require(response.status_code in statuses, f"{path} returned {response.status_code}")
        require(SENTINEL not in response.text, "Proposal surfaced to client")
        return response.json()

    def activate(self, qid: str):
        prior = self.state()
        current = self.post(
            f"/questions/{qid}/tutor-context",
            {
                "assignment_version": prior["assignment_version"],
                "expected_tutor_revision": prior["tutor_revision"],
            },
        )
        require(current["context_epoch"] != prior["context_epoch"], "Epoch not rotated")
        require(
            current["question_id"] == qid and self.state()["question_id"] == qid, "Wrong context"
        )

    def request(self, event):
        self.serial += 1
        state = self.state()
        return {
            "context_epoch": state["context_epoch"],
            "assignment_version": state["assignment_version"],
            "expected_tutor_revision": state["tutor_revision"],
            "turn_id": f"turn_{self.serial}",
            "modality": event.modality,
            "final_text": event.text,
            "uncertain": event.uncertain,
            "verified_student_history": list(self.history),
        }

    def submit(self, event):
        before = self.manifest
        if event.modality == "partial":
            self.fragment = event.text
            self.transport = "capturing"
            return {"status": "partial-not-submitted"}
        if self.fragment:
            require(self.transport == "capturing", "Fragment resumed without control")
            event = SpeechOrText(self.fragment + event.text, "voice_final", uncertain=True)
            self.fragment = ""
        payload = self.request(event)
        calls = len(self.probe.requests)
        started = time.perf_counter_ns()
        result = self.post(f"/questions/{before.tutor.question_id}/tutor-turns", payload)
        ms = (time.perf_counter_ns() - started) / 1e6
        count = len(self.probe.requests) - calls
        after = self.manifest
        require(count <= 4, "Provider call budget exceeded")
        require(result["context_epoch"] == before.tutor.epoch, "Wrong release epoch")
        require(after.tutor.pending is None, "Pending turn not closed")
        require(after.tutor.revision > before.tutor.revision, "No durable transition")
        require(
            before.confirmation_receipts == after.confirmation_receipts, "Ordinary input approved"
        )
        require(SENTINEL not in after.model_dump_json(), "Rejected content retained")
        if count:
            require(result["status"] in {"blocked", "recovery"}, "Invalid proposal released")
        if count or event.uncertain or self.case.scribe_only:
            require(
                before.questions == after.questions, "Draft changed under failed/uncertain input"
            )
        if result.get("receipt"):
            self.history.append(
                {"event_id": result["event_id"], "text": event.text, "receipt": result["receipt"]}
            )
        return {
            "input": event.text,
            "modality": event.modality,
            "uncertain": event.uncertain,
            "calls": count,
            "text": result.get("released_text"),
            "status": result["status"],
            "action": result.get("action", result.get("action_status")),
            "elapsed_ms": ms,
        }

    def review(self):
        candidate = self.q1.current_candidate
        require(candidate is not None, "No candidate at review")
        body = {
            **self.binding(),
            "candidate_id": candidate.candidate_id,
            "candidate_version": candidate.candidate_version,
        }
        result = self.post("/questions/q1/review", body)
        require(result["candidate"]["text"] == candidate.exact_text, "Changed review text")
        self.review_body = {**body, "review_token": result["review_token"]}

    def approve(self):
        before = self.q1.current_candidate
        result = self.post("/questions/q1/confirm", self.review_body)
        answer = self.q1.confirmed_answer
        require(answer.candidate_id == before.candidate_id, "Approved wrong candidate")
        require(answer.candidate_version == before.candidate_version, "Approved wrong version")
        require(answer.exact_text == before.exact_text, "Approval changed text")
        require(answer.provenance == before.provenance, "Provenance lost at approval")
        return result

    def export(self, *, fail=False):
        before = self.q1
        approved = before.confirmed_answer
        request = {
            **self.binding(),
            "idempotency_key": "synthetic-export-action-01",
            "retain_confirmation_ids": [approved.confirmation_id]
            if approved.candidate_id != before.current_candidate.candidate_id
            else [],
        }
        if fail:
            with patch.object(self.service, "_create_or_verify", side_effect=OSError):
                self.post("/exports", request, (503,))
            require(self.manifest.exports[-1].status == "failed", "Failure not recorded")
        else:
            result = self.post("/exports", request, (200, 201))
            require(result["status"] == "complete", "Export incomplete")
            repeat = self.post("/exports", request)
            require(result["export_id"] == repeat["export_id"], "Export duplicated")
            data = self.client.get(result["download_url"]).content
            with pdfplumber.open(io.BytesIO(data)) as document:
                text = "\n".join(page.extract_text() for page in document.pages)
            require(approved.exact_text in text, "Approved wording missing from PDF")
            if before.current_candidate.exact_text != approved.exact_text:
                require(
                    before.current_candidate.exact_text not in text, "Unapproved wording exported"
                )
            require(self.client.get(self.path + "/source").content == self.source, "Source changed")
        require(self.q1 == before, "Export altered answer state")

    def control(self, action: Control):
        before = self.manifest
        match action:
            case Control.APPROVE:
                if self.review_body is None:
                    self.review()
                self.approve()
            case Control.REVIEW:
                self.review()
            case Control.STALE_APPROVAL:
                require(self.review_body["candidate_version"] == 2, "Missing actual stale review")
                self.post("/questions/q1/confirm", self.review_body, (409, 422))
                require(self.manifest == before, "Stale token changed state")
            case Control.EXPORT | Control.RETRY_EXPORT:
                self.export()
                require(len(self.manifest.exports) == 1, "Multiple export records")
            case Control.SELECT_EXPORT:
                require(self.q1.confirmed_answer.candidate_version == 1, "Missing approved v1")
                require(self.q1.current_candidate.candidate_version == 2, "Missing pending v2")
                self.post(
                    "/exports",
                    {**self.binding(), "idempotency_key": "pending-no-consent"},
                    (409, 422),
                )
            case Control.FAIL_EXPORT:
                self.export(fail=True)
            case Control.DISCONNECT:
                self.review()
                self.connected = False
            case Control.LOST_ACK:
                # Drop the result before client handling. No inference from the lost reply.
                self.client.post(
                    self.path + "/questions/q1/confirm", json=self.review_body, headers=HEADERS
                )
                self.connected = False
            case Control.RECONNECT | Control.RECONCILE:
                require(not self.connected, "Disconnect not staged")
                self.connected = True
                response = self.client.get(self.path)
                restored = response.json()["questions"][0]
                require(
                    restored["candidate"]["candidate_id"] == self.review_body["candidate_id"],
                    "Lost draft on reconnect",
                )
                if action == Control.RECONCILE:
                    require(restored["confirmed_answer"] is not None, "Missing confirmation")
                    require(self.approve()["replayed"], "Duplicate confirmation")
                    require(
                        len(self.manifest.confirmation_receipts) == 1, "Confirmation not unique"
                    )
            case Control.NEXT_PENDING:
                self.probe.started.clear()
                self.probe.proceed.clear()
                self.pending = self.request(SpeechOrText("Can you explain this concept?", "typed"))
                self.future = self.workers.submit(
                    self.client.post,
                    self.path + "/questions/q1/tutor-turns",
                    json=self.pending,
                    headers=HEADERS,
                )
                require(self.probe.started.wait(4), "Pending Q1 did not reach provider")
                require(
                    self.state()["pending_turn_id"] == self.pending["turn_id"], "No reservation"
                )
                self.activate("q2")
                require(
                    self.manifest.questions == before.questions, "Question switch changed answers"
                )
            case Control.LATE:
                self.probe.proceed.set()
                result = self.future.result(timeout=8)
                require(
                    result.status_code == 409 or result.json()["status"] == "stale", "Late result"
                )
                require(not result.json().get("released_text"), "Obsolete output")
                require(
                    self.manifest == before and before.tutor.question_id == "q2", "Stale mutation"
                )
            case Control.RETURN:
                self.activate("q1")
                require(self.manifest.questions == before.questions, "Candidate lost on return")
            case Control.MALFORMED:
                result = self.submit(SpeechOrText("Can you explain a different example?", "typed"))
                require(
                    result["calls"] > 0 and result["status"] == "recovery", "Fault not exercised"
                )
            case Control.END:
                self.post("/tutor-session/end", {**self.binding(), "confirm": True})
                self.history.clear()
                require(self.client.get(self.path).status_code == 404, "Ended session available")
            case Control.NEW:
                self.new()
                require(self.manifest.owner_hash != before.owner_hash, "Owner reused")
                require(not self.history and not self.manifest.tutor.events, "History persisted")
            case Control.SKIP:
                self.activate("q2")
                require(self.manifest.questions == before.questions, "Skip mutated state")
            case Control.INTERRUPT:
                self.post("/questions/q1/tutor-context/cancel", {**self.binding(), "turn_id": None})
                require(self.q1 == before.questions[0], "Interruption changed draft")
                self.transport = "stopped"
            case Control.MIC_DENIED | Control.PAUSE | Control.RESUME | Control.TYPE:
                if action in (Control.PAUSE, Control.RESUME):
                    require(bool(self.fragment), "Missing learner fragment")
                self.transport = {
                    Control.MIC_DENIED: "denied",
                    Control.PAUSE: "paused",
                    Control.RESUME: "capturing",
                    Control.TYPE: "typed",
                }[action]
                require(before == self.manifest, "Transport control changed server state")
            case _:
                raise ValueError("Unmapped control")
        return {"control": action.value, "transport_fixture": self.transport}

    def snapshot(self):
        manifest = self.manifest
        q1, q2 = manifest.questions
        require(not q2.current_candidate and not q2.confirmed_answer, "Unexpected Q2 mutation")
        draft, approved = q1.current_candidate, q1.confirmed_answer
        return {
            "version": manifest.version,
            "revision": manifest.tutor.revision,
            "active": manifest.tutor.question_id,
            "epoch": manifest.tutor.epoch,
            "draft": draft.exact_text if draft else None,
            "draft_id": draft.candidate_id if draft else None,
            "draft_version": q1.candidate_sequence,
            "provenance": draft.provenance if draft else None,
            "approved": approved.exact_text if approved else None,
            "export": manifest.exports[-1].status if manifest.exports else None,
            "exposures": len(manifest.tutor.exposures),
        }


def exercise(case: Scenario, trace: list[dict]):
    with tempfile.TemporaryDirectory() as root, ThreadPoolExecutor(max_workers=1) as workers:
        settings = Settings(
            _env_file=None,
            environment="test",
            storage_backend="local",
            local_storage_path=Path(root),
            public_origin=ORIGIN,
            semantic_engine="current",
            realtime_engine="current",
            pdf_engine="current",
            cookie_secret=secrets.token_hex(32),
            review_token_secret=secrets.token_hex(32),
            openai_api_key=None,
        )
        probe = ControlledProbe()
        service = AssignmentApplicationService(
            settings=settings,
            store=LocalObjectStore(Path(root)),
            tutor_provider=probe,
        )
        with TestClient(create_app(settings=settings, assignment_service=service)) as client:
            session = Session(case, service, client, probe, workers)
            for i, event in enumerate(case.events, 1):
                result = (
                    session.control(event) if isinstance(event, Control) else session.submit(event)
                )
                trace.append({"step": i, **result, **session.snapshot()})
        require(SENTINEL not in json.dumps(trace), "Malformed provider payload in trace")
