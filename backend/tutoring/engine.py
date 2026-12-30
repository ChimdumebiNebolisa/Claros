"""One assignment CAS root for both typed and completed transcription events."""

from __future__ import annotations

import asyncio
import hmac
from functools import partial
from time import monotonic
from typing import TYPE_CHECKING

from backend.api.errors import ClarosError
from backend.api.models import (
    Candidate,
    CandidateOrigin,
    RephraseResponse,
    StudentAttribution,
    TutorTurnResult,
)
from backend.domain.errors import DomainError
from backend.domain.identifiers import new_identifier
from backend.domain.models import (
    AssignmentManifest,
    AssignmentStatus,
    DirectTypedInteraction,
    GuidedFinalInteraction,
    StudentEditInteraction,
)
from backend.domain.models import (
    CandidateOrigin as Origin,
)
from backend.domain.workflow import record_rephrase, replace_candidate
from backend.realtime.speech import SpeechRenderer
from backend.security import review_token_digest
from backend.tutoring import ledger, planner
from backend.tutoring.models import (
    DEADLINE,
    Authority,
    EndSession,
    Event,
    TutorActivation,
    TutorCancel,
    TutorSpeech,
    TutorState,
    TutorTurn,
)
from backend.tutoring.provider import Provider
from backend.tutoring.semantics import Decision, Learner, Task, deterministic, render, restriction

if TYPE_CHECKING:
    from backend.service import AssignmentApplicationService
    from backend.storage.manifests import VersionedManifest


def conflict(m: AssignmentManifest) -> ClarosError:
    return ClarosError(
        code="tutor_context_conflict",
        message="This worksheet changed. Reopen the current question before continuing.",
        status_code=409,
        version=m.version,
        recoverable=True,
    )


def check_document(
    m: AssignmentManifest, epoch: str | None, question_id: str | None = None
) -> None:
    t = m.tutor
    if t.epoch and (epoch != t.epoch or (question_id and t.question_id != question_id)):
        raise conflict(m)
    if t.policy in {"closed", "excluded"}:
        raise ClarosError(
            code="assistance_restricted",
            message="Please ask a teacher or trusted adult about approved assistance.",
            status_code=403,
            version=m.version,
            recoverable=False,
        )


def change_context(m: AssignmentManifest, t: Authority, now) -> AssignmentManifest:
    questions = []
    for q in m.questions:
        tokens = tuple(
            r if r.invalidated_at or r.consumed_at else r.model_copy(update={"invalidated_at": now})
            for r in q.review_tokens
        )
        questions.append(q.model_copy(update={"review_tokens": tokens}))
    return m.model_copy(update={"questions": tuple(questions), "tutor": t})


def _candidate(qid, c):
    return Candidate(
        candidate_id=c.candidate_id,
        candidate_version=c.candidate_version,
        question_id=qid,
        text=c.exact_text,
        origin=CandidateOrigin(c.origin.value),
        attribution=StudentAttribution(c.attribution.value),
        provenance=c.provenance,
        created_at=c.created_at,
    )


def _apply(m, q, d: Decision, now, source_text):
    if d.action in {"compose", "edit"}:
        previous = q.current_candidate or q.confirmed_answer
        if previous:
            operation = StudentEditInteraction(
                prior_candidate_id=previous.candidate_id,
                prior_candidate_version=previous.candidate_version,
            )
            origin = Origin.STUDENT_EDITED
        elif any(
            e.question_id == q.question_id and e.strategy != "rephrase" for e in m.tutor.exposures
        ):
            operation = GuidedFinalInteraction(
                realtime_session_id=m.tutor.epoch,
                source_turn_ids=(d.origin.event_id,),
                input="voice" if m.tutor.pending.modality == "voice_final" else "typed",
            )
            origin = Origin.STUDENT_AFTER_GUIDANCE
        else:
            operation = DirectTypedInteraction()
            origin = Origin.STUDENT_VERBATIM
        m, c = replace_candidate(
            m,
            question_id=q.question_id,
            assignment_version=m.version,
            exact_text=d.candidate,
            source_text=source_text,
            origin=origin,
            interaction=operation,
            now=now,
        )
        return m, _candidate(q.question_id, c), None
    if d.action == "rephrase":
        c = q.current_candidate
        if c is None or not d.candidate:
            raise ledger.Conflict
        m, r = record_rephrase(
            m,
            question_id=q.question_id,
            assignment_version=m.version,
            candidate_id=c.candidate_id,
            candidate_version=c.candidate_version,
            suggestion_text=d.candidate,
            now=now,
        )
        suggestion = Candidate(
            candidate_id=r.suggestion_candidate_id,
            candidate_version=r.suggestion_candidate_version,
            question_id=q.question_id,
            text=r.suggestion_text,
            origin=CandidateOrigin.CLAROS_REPHRASE,
            attribution=StudentAttribution.SUGGESTED_WORDING,
            provenance="mixed",
            created_at=now,
        )
        return (
            m,
            None,
            RephraseResponse(
                version=m.version,
                rephrase_id=r.rephrase_id,
                original=_candidate(q.question_id, c),
                suggestion=suggestion,
                factual_delta_safe=True,
            ),
        )
    return m, None, None


class TutorEngine:
    def __init__(self, service: AssignmentApplicationService, provider: Provider | None):
        self.service = service
        self.provider = provider
        self.speech = SpeechRenderer(service.settings, service.store)
        self.key = service.settings.review_token_secret.get_secret_value().encode()
        self.running: dict[str, asyncio.Task] = {}
        self.owners: set[str] = set()

    async def _load(self, aid, cookie) -> VersionedManifest:
        s = self.service
        observed, _ = await s._run_storage(partial(s._load_owned, aid, cookie))
        m = observed.manifest
        if m.status != AssignmentStatus.READY or not m.question_setup_verified:
            raise conflict(m)
        return observed

    async def _save(self, observed, m):
        s = self.service
        return await s._run_storage(
            partial(s._save, observed, m), version=observed.manifest.version, mutation=True
        )

    def _state(self, m: AssignmentManifest) -> TutorState:
        t = m.tutor
        last = t.events[-1] if t.events else None
        enabled = self.service.settings.tutoring_enabled
        return TutorState(
            context_epoch=t.epoch,
            question_id=t.question_id,
            tutor_revision=t.revision,
            assignment_version=m.version,
            pending_turn_id=t.pending.turn_id if t.pending else None,
            latest_turn_id=last.turn_id
            if last and last.release_revision == t.revision and last.result_version == m.version
            else None,
            policy=t.policy,
            history_incomplete=t.legacy_unknown or bool(last and last.epoch != t.epoch),
            generation_available=bool(
                enabled
                and self.provider
                and not t.full
                and not t.legacy_unknown
                and t.policy == "active"
            ),
            voice_available=bool(
                self.service.settings.transcription_scope_verified
                and self.service.realtime_credential_issuer
                and t.policy in {"active", "scribe_only"}
            ),
        )

    async def state(self, assignment_id, owner_cookie) -> TutorState:
        observed = await self._load(assignment_id, owner_cookie)
        m = observed.manifest
        if m.tutor.pending and m.tutor.pending.deadline <= self.service._now():
            t = ledger.invalidate(m.tutor, self.service._now())
            await self._save(observed, m.model_copy(update={"tutor": t}))
            m = m.model_copy(update={"tutor": t})
        return self._state(m)

    async def activate(self, assignment_id, question_id, body: TutorActivation, owner_cookie):
        observed = await self._load(assignment_id, owner_cookie)
        m = observed.manifest
        if (
            m.version != body.assignment_version
            or body.expected_tutor_revision != m.tutor.revision
            or not any(q.question_id == question_id for q in m.questions)
        ):
            raise conflict(m)
        now = self.service._now()
        t = ledger.invalidate(m.tutor, now).model_copy(
            update={"question_id": question_id, "epoch": new_identifier("ctx")}
        )
        saved = await self._save(observed, change_context(m, t, now))
        self.interrupt(m.tutor.pending)
        return self._state(saved.manifest)

    def interrupt(self, event: Event | None):
        if event and (job := self.running.get(event.event_id)):
            job.get_loop().call_soon_threadsafe(job.cancel)

    async def cancel(self, assignment_id, question_id, body: TutorCancel, owner_cookie):
        observed = await self._load(assignment_id, owner_cookie)
        m = observed.manifest
        t = m.tutor
        if (
            body.assignment_version != m.version
            or t.epoch != body.context_epoch
            or t.question_id != question_id
            or (body.turn_id is None and t.pending is not None)
            or (body.turn_id and (not t.pending or body.turn_id != t.pending.turn_id))
        ):
            raise conflict(m)
        now = self.service._now()
        if body.turn_id is None:
            question = next(q for q in m.questions if q.question_id == question_id)
            current = next(
                (
                    token
                    for token in reversed(question.review_tokens)
                    if not token.invalidated_at and not token.consumed_at and token.expires_at > now
                ),
                None,
            )
            if current and (
                not body.review_token
                or not hmac.compare_digest(
                    current.token_digest, review_token_digest(body.review_token, self.key)
                )
            ):
                raise conflict(m)
        elif body.review_token:
            raise conflict(m)
        saved = await self._save(observed, change_context(m, ledger.invalidate(t, now), now))
        self.interrupt(t.pending)
        return self._state(saved.manifest)

    async def end(self, assignment_id, body: EndSession, owner_cookie):
        observed = await self._load(assignment_id, owner_cookie)
        m = observed.manifest
        if (
            m.version != body.assignment_version
            or m.tutor.epoch != body.context_epoch
            or body.confirm is not True
        ):
            raise conflict(m)
        now = self.service._now()
        t = ledger.invalidate(m.tutor, now).model_copy(
            update={"ended": True, "question_id": None, "epoch": ""}
        )
        saved = await self._save(observed, change_context(m, t, now))
        self.interrupt(m.tutor.pending)
        return self._state(saved.manifest)

    def _replay(self, m, turn, event, history: tuple[Learner, ...]):
        t = m.tutor
        state = self._state(m)
        current = (
            event.status == "committed"
            and event.release_revision == t.revision
            and event.result_version == m.version
        )
        text = None
        if current:
            release = next(
                (
                    e
                    for e in t.exposures
                    if e.event_id == event.event_id and e.strategy != "rephrase"
                ),
                None,
            )
            if release:
                learner = Learner(
                    event_id=event.event_id,
                    question_id=event.question_id,
                    text=turn.final_text,
                    modality=event.modality,
                    uncertain=event.uncertain,
                )
                try:
                    text = render(release.segments, (*history, learner))
                except ValueError:
                    text = None
        # A canceled response may hide a successful edit. Only this exact
        # event's still-current write can supply a draft for reconciliation.
        candidate = None
        if (
            current
            and state.latest_turn_id == event.turn_id
            and event.result_version == turn.assignment_version + 1
            and event.epoch == state.context_epoch
            and event.question_id == state.question_id
            and not state.pending_turn_id
        ):
            question = next((q for q in m.questions if q.question_id == event.question_id), None)
            if question and question.current_candidate:
                candidate = _candidate(event.question_id, question.current_candidate)
        committed = event.status == "committed"
        return TutorTurnResult(
            **state.model_dump(),
            turn_id=turn.turn_id,
            status="duplicate",
            candidate=candidate,
            receipt=event.receipt if committed else None,
            event_id=event.event_id,
            released_text=text,
            reconciliation="unrecoverable" if committed and text is None else event.status,
        )

    async def _decision(self, m, ctx, event, deadline, timings):
        if (
            not self.service.settings.tutoring_enabled
            or m.tutor.legacy_unknown
            or self.provider is None
            or m.owner_hash in self.owners
            or len(self.running) >= self.service.settings.tutor_max_in_flight
        ):
            return await planner.decide(ctx, None)
        self.owners.add(m.owner_hash)

        if event.modality == "voice_final" and timings is not None:
            timings.append(("live_missing", 0))
        job = asyncio.create_task(
            planner.decide(
                ctx,
                self.provider,
                deadline=deadline,
                timings=timings,
            )
        )
        self.running[event.event_id] = job
        try:
            # Leave time to re-read the reservation and commit the safe recovery
            # reply. The original deadline and cancellation checks still apply.
            return await asyncio.wait_for(job, max(0, deadline - monotonic() - 1))
        except asyncio.CancelledError:
            if asyncio.current_task().cancelling():
                raise
            return Decision(status="stale", released_text="")
        except Exception:
            return planner.RECOVERY
        finally:
            self.running.pop(event.event_id, None)
            self.owners.discard(m.owner_hash)

    async def turn(
        self, assignment_id, question_id, body: TutorTurn, owner_cookie, *, timings=None
    ) -> TutorTurnResult:
        s = self.service

        def record(stage, start):
            if timings is not None:
                timings.append((stage, round((monotonic() - start) * 1000)))

        started = monotonic()
        deadline = started + DEADLINE
        observed = await self._load(assignment_id, owner_cookie)
        m = observed.manifest
        scope = (m.owner_hash, m.assignment_id)
        try:
            history = ledger.verify_history(m.tutor, self.key, scope, body)
        except ledger.Conflict:
            raise conflict(m) from None
        mac = ledger.request_mac(self.key, scope, question_id, body)
        for event in m.tutor.events:
            if event.turn_id == body.turn_id:
                if not hmac.compare_digest(mac, event.request_mac):
                    raise conflict(m)
                if event.status == "reserved" and event.deadline <= s._now():
                    await self.state(assignment_id, owner_cookie)
                    return await self.turn(
                        assignment_id, question_id, body, owner_cookie, timings=timings
                    )
                return self._replay(m, body, event, history)
        q = next((q for q in m.questions if q.question_id == question_id), None)
        t = m.tutor
        if (
            not q
            or body.assignment_version != m.version
            or t.question_id != question_id
            or t.epoch != body.context_epoch
            or t.revision != body.expected_tutor_revision
        ):
            raise conflict(m)
        if t.full:
            return TutorTurnResult(
                **self._state(m).model_dump(),
                turn_id=body.turn_id,
                status="blocked",
                released_text="Conversation is full. Type in Your answer to continue.",
                reconciliation="exhausted",
            )
        try:
            t, event = ledger.reserve(
                t,
                key=self.key,
                scope=scope,
                question_id=question_id,
                turn=body,
                now=s._now(),
                event_id=new_identifier("evt"),
            )
        except ledger.Conflict:
            raise conflict(m) from None
        record("load", started)
        started = monotonic()
        s._check_rate_limit(scope="tutor", subject=m.owner_hash, limit=30, window_seconds=60)
        ir = None
        if any(item.context_block_ids for item in m.questions):
            # Reuse only immutable document IR from this authorized live session.
            # All mutable questions, policy, drafts and revision checks stay current.
            session = self.speech.sessions.get(m.owner_hash)
            if session and session.binding.assignment_id == m.assignment_id:
                ir = session.prepared_ir
            if ir is None:
                ir = await s._run_storage(partial(s._load_ir, m), version=m.version)
        tasks = []
        for item in m.questions:
            source, image_unavailable = (
                ir.reconstruct_context(item.context_block_ids) if ir else (None, False)
            )
            tasks.append(
                Task(
                    question_id=item.question_id,
                    prompt=item.exact_prompt,
                    directions=item.instruction,
                    source=source,
                    image_unavailable=image_unavailable,
                )
            )
        policy = t.policy
        for item in m.questions:
            for wording in (item.current_candidate, item.confirmed_answer):
                if wording:
                    policy = restriction(wording.exact_text, policy)
        for task in tasks:
            policy = restriction(
                "\n".join((task.prompt, task.source or "", task.directions or "")),
                policy,
                source=True,
            )
        t = t.model_copy(update={"policy": policy})
        ctx = ledger.context(
            t,
            body,
            tuple(tasks),
            history,
            q.current_candidate.exact_text if q.current_candidate else None,
            q.confirmed_answer.exact_text if q.confirmed_answer else None,
        )
        record("context", started)
        # A fixed acknowledgment or focus handoff needs no remote work between reserve and
        # commit. Publish both in one generation-checked write. A racing change
        # still fails the same CAS, and a retry still gets the committed receipt.
        decision = deterministic(ctx) if body.modality == "voice_final" else None
        live = self.speech.sessions.get(m.owner_hash)
        direct = bool(
            body.modality == "voice_final"
            and body.explicit_intent in {"none", "help"}
            and not body.uncertain
            and ctx.policy == "active"
            # A receipt request may arrive after the socket closes or on another
            # instance. It can suppress generation, never authorize a worksheet action.
            and ((live and live.claim(m, event, body.final_text)) or body.live_ack)
        )
        if direct:
            if timings is not None:
                timings.append(("direct_live", 0))
            # The microphone already has its own audio and caption stream.
            # Sign only the learner event. No invented reply, replay or model action.
            if decision is None or (decision.action == "respond" and decision.status != "blocked"):
                decision = Decision(released_text="")
        if (
            decision
            and decision.action in {"respond", "focus_answer", "focus_message"}
            and decision.status == "released"
        ):
            latest = reserved = observed
            active = m.model_copy(update={"tutor": t})
        else:
            try:
                started = monotonic()
                reserved = await self._save(observed, m.model_copy(update={"tutor": t}))
                record("reserve", started)
            except ClarosError as error:
                return await self._reconcile(m, body, history, mac, owner_cookie, error)
            decision = await self._decision(reserved.manifest, ctx, event, deadline, timings)
            if (
                body.modality == "voice_final"
                and decision.action == "respond"
                and decision.status == "released"
                and event.deadline > s._now()
                and monotonic() < deadline
            ):
                # Reauthorize at commit. The conditional write below checks the
                # exact reserved generation, including cross-tab cancellations.
                # A separate GET here would still race that same write.
                s._require_owner(reserved.manifest, owner_cookie)
                latest = reserved
            else:
                started = monotonic()
                latest = await self._load(assignment_id, owner_cookie)
                record("refresh", started)
            active = latest.manifest
        if (
            latest.generation != reserved.generation
            or active.tutor.pending != event
            or decision.status == "stale"
            or event.deadline <= s._now()
            or monotonic() >= deadline
        ):
            if active.tutor.pending == event:
                active = active.model_copy(
                    update={"tutor": ledger.invalidate(active.tutor, s._now())}
                )
                await self._save(latest, active)
            return TutorTurnResult(
                **self._state(active).model_dump(), turn_id=body.turn_id, status="stale"
            )
        try:
            source_text = (
                next(task.source for task in tasks if task.question_id == question_id) or ""
            )
            updated, candidate, rephrase = _apply(active, q, decision, s._now(), source_text)
            terminal = ledger.commit(
                t,
                event,
                ctx,
                decision,
                now=s._now(),
                version=updated.version,
                live_ack=direct and decision == Decision(released_text=""),
            )
        except (DomainError, ValueError):
            updated = active
            candidate = rephrase = None
            decision = planner.RECOVERY
            terminal = ledger.commit(t, event, ctx, decision, now=s._now(), version=active.version)
        try:
            started = monotonic()
            saved = await self._save(latest, updated.model_copy(update={"tutor": terminal}))
            record("commit", started)
        except ClarosError as error:
            return await self._reconcile(m, body, history, mac, owner_cookie, error)
        return TutorTurnResult(
            **self._state(saved.manifest)
            .model_copy(update={"history_incomplete": not ctx.history_complete})
            .model_dump(),
            turn_id=body.turn_id,
            status=decision.status,
            event_id=event.event_id,
            receipt=event.receipt,
            speech_receipt=(
                self.speech.receipt(event.event_id, decision.released_text)
                if self.speech.enabled
                and not direct
                and terminal.policy == "active"
                and decision.action == "respond"
                and decision.status in {"released", "clarify", "recovery"}
                and 0 < len(decision.released_text) <= 2000
                else None
            ),
            released_text=decision.released_text,
            action=decision.action,
            candidate_text=decision.candidate,
            candidate=candidate,
            rephrase=rephrase,
            target_question_id=decision.target_question_id,
        )

    async def render_speech(self, aid, qid, body: TutorSpeech, cookie):
        async def current():
            m = (await self._load(aid, cookie)).manifest
            state = self._state(m)
            if (
                not self.speech.enabled
                or state.policy != "active"
                or state.question_id != qid
                or state.context_epoch != body.context_epoch
                or state.assignment_version != body.assignment_version
                or state.tutor_revision != body.tutor_revision
                or state.latest_turn_id != body.turn_id
                or state.pending_turn_id
                or not hmac.compare_digest(
                    self.speech.receipt(m.tutor.events[-1].event_id, body.released_text),
                    body.speech_receipt,
                )
            ):
                raise conflict(m)
            return m

        m = await current()
        return self.speech.stream(
            m.owner_hash, m.tutor.events[-1].event_id, body.released_text, current
        )

    async def _reconcile(self, m, body, history, mac, cookie, error):
        latest = (await self._load(m.assignment_id, cookie)).manifest
        for event in latest.tutor.events:
            if event.turn_id == body.turn_id and hmac.compare_digest(event.request_mac, mac):
                if event.status in {"canceled", "expired"}:
                    return TutorTurnResult(
                        **self._state(latest).model_dump(), turn_id=body.turn_id, status="stale"
                    )
                return self._replay(latest, body, event, history)
        raise error
