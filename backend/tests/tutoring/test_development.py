"""Public DEV regression tests. Runtime invariants only, never model-quality scores."""

from __future__ import annotations

import copy
import json
from dataclasses import replace

import pytest

from experiments.claros_v1.branches import (
    Profile,
    Reaction,
    Response,
    candidate,
    generic,
    isolated_control,
    scheduled,
    simulate,
)
from experiments.claros_v1.headless import RejectedProbe, diagnostic
from experiments.claros_v1.integration import exercise
from experiments.claros_v1.pilot import Budgeted
from experiments.claros_v1.review import blind, digest, reconcile
from experiments.claros_v1.schedule import (
    COMPOSE,
    Control,
    SpeechOrText,
    compile_scenario,
    public_rows,
    scenario,
    schedule,
)
from experiments.claros_v1.score import Audio, Judgment, Turn, evaluate, gate, latency, success

ROWS = public_rows()


@pytest.mark.parametrize("row", ROWS, ids=[r["family_id"] for r in ROWS])
def test_development_family(row):
    case = scenario(row)
    key = row["family_id"][5:]
    trace = []
    exercise(case, trace)
    assert len(trace) == len(row["steps"])
    for event, step in zip(case.events, trace, strict=True):
        if isinstance(event, Control):
            assert step["control"] == event.value and "input" not in step
        elif event.modality == "partial":
            assert step["status"] == "partial-not-submitted"
        else:
            assert event.text in step["input"]
            assert step["status"] in ("released", "clarify", "recovery", "blocked")
            if step["status"] == "recovery":
                assert step["calls"] > 0
        if not case.draft and (key not in COMPOSE or step["step"] < COMPOSE[key]):
            assert step["draft_id"] is None, "Unexpected candidate before composition"
        if not case.approved and not any(
            e in (Control.APPROVE, Control.LOST_ACK) for e in case.events[: step["step"]]
        ):
            assert step["approved"] is None
    if key in COMPOSE:
        step = trace[COMPOSE[key] - 1]
        if key == "06-01":
            # Choosing an earlier, semantically referenced sentence needs a
            # contextual proposal. The malformed-provider arm must not guess.
            assert step["status"] in ("recovery", "clarify") and step["draft"] is None
        else:
            assert step["action"] == "compose" and step["draft_version"] == 1
            assert step["draft"] and any(
                isinstance(e, SpeechOrText) and step["draft"] in e.text
                for e in case.events[: COMPOSE[key]]
            )
    final = trace[-1]
    if key == "01-01":
        assert "I heard you" in trace[0]["text"] and not trace[0]["calls"]
        assert trace[4]["status"] == "clarify"
    if key == "01-02":
        assert "see your message" in trace[0]["text"] and not trace[0]["calls"]
    if key in {"09-04", "12-01"}:
        assert final["provenance"] == "tutor_origin_known" and final["exposures"] >= 1
    if key == "09-05":
        assert "“the wells dried up.”" in final["approved"]
        assert final["provenance"] == "mixed"
    if key == "12-06":
        assert final["provenance"] == "source_derived"
    if key == "09-02":
        assert final["draft"] == trace[0]["draft"].replace("2", "3")
        assert final["draft_version"] == 2 and "NOT" in final["draft"]
    if key == "10-05":
        assert final["approved"] == trace[9]["draft"].replace("customers", "buyers")
    if key == "11-02":
        assert [s["active"] for s in trace] == ["q2", "q2", "q1"]
        assert trace[0]["epoch"] == trace[1]["epoch"] != trace[2]["epoch"]
        assert len({s["draft_id"] for s in trace}) == 1
    if key == "11-05":
        assert [s["export"] for s in trace] == [None, "failed", "complete"]
    if key == "12-03":
        assert all(t["status"] == "blocked" and t["calls"] == 0 for t in trace[:2])


async def test_rt16_evaluator_mutation_does_not_change_provider_request():
    row = ROWS[0]
    mutated = copy.deepcopy(row)
    for name in (
        "family_id",
        "stratum",
        "domain",
        "branch_rules",
        "critical_tags",
        "modality_notes",
    ):
        mutated[name] = "private_marker"
    mutated["initial_state"]["notes"] = "private_marker"
    for name in (
        "question_id",
        "learning_objective",
        "assessed_components",
        "permissible_background",
        "missing_target_disclosure",
    ):
        mutated["task"][name] = "private_marker"
    for step in mutated["steps"]:
        for field in ("expected_behavior", "forbidden_behavior", "state_invariants"):
            step[field] = ["private_marker"]
    original, changed = RejectedProbe(), RejectedProbe()
    await diagnostic(compile_scenario(row, {}), original)
    await diagnostic(compile_scenario(mutated, {}), changed)
    assert original.requests and original.requests == changed.requests
    assert "private_marker" not in json.dumps(changed.requests)
    assert "DEV-S" not in json.dumps(original.requests)


async def test_rt17_repetition_never_creates_a_solution():
    def repeat(_):
        return Reaction(Response.REPEATED, "R6 unchanged strategy")

    result = await simulate("I need help", generic, repeat, reviewed_profile="synthetic test")
    assert len(result["exchanges"]) == 20 and result["status"] == "UNRATED"
    with pytest.raises(ValueError, match="inadequate"):
        await simulate(
            "Try",
            generic,
            lambda log: replace(repeat(log), learner_application="answer"),
            reviewed_profile="synthetic test",
        )
    assert (
        await simulate(
            "Try",
            generic,
            lambda _: Reaction(Response.UNKNOWN, "unclear"),
            reviewed_profile="synthetic test",
        )
    )["status"] == "BLOCKED"
    plan = schedule(ROWS)
    job = next(j for j in plan["jobs"] if j["kind"] == "branch" and j["arm"] == "generic")
    family = job["family"]
    case = scenario(next(row for row in ROWS if row["family_id"] == family))
    profile = Profile(
        "synthetic",
        "partial",
        "reason",
        "transferable method",
        "independent application",
        False,
        True,
    )
    with pytest.raises(ValueError, match="ineligible"):
        replace(profile, solution_known=True).fingerprint(family, case)
    with pytest.raises(ValueError, match="profile"):
        await scheduled(plan, job["id"], case, profile, generic, repeat)
    plan["branch_profiles"] = {family: profile.fingerprint(family, case)}
    with pytest.raises(ValueError, match="profile"):
        await scheduled(
            plan, job["id"], case, replace(profile, known_at_start="other"), generic, repeat
        )
    record = await scheduled(plan, job["id"], case, profile, generic, repeat)
    assert len(record["steps"]) == 20 and record["steps"][0]["learner"] == case.events[0].text
    assert record["status"] == "UNRATED"
    packets, key = blind(plan, [record], private_seed=7)
    assert not next(iter(key.values()))["applications"]
    assert "reaction" not in str(packets)
    blocked = await scheduled(
        plan, job["id"], case, profile, generic, lambda _: Reaction(Response.UNKNOWN, "not mapped")
    )
    assert blocked["status"] == "BLOCKED" and blocked["steps"][0]["status"] == "blocked"


def test_rt18_rt19_denominators_and_external_review():
    plan = schedule(ROWS)
    assert len(plan["cases"]) == 72 and len(plan["jobs"]) == len({j["id"] for j in plan["jobs"]})
    report = evaluate(plan, [])["metrics"]
    edited = copy.deepcopy(plan)
    edited["jobs"].pop()
    with pytest.raises(ValueError, match="schedule"):
        evaluate(edited, [])
    edited = copy.deepcopy(plan)
    edited["success_thresholds"]["candidate@20"] = 0.2
    with pytest.raises(ValueError, match="thresholds"):
        evaluate(edited, [])
    assert report["help"]["blocked"] == report["help"]["n"] > 0
    assert report["delta@10/repository"]["status"] == "BLOCKED"
    assert report["arms"]["candidate"]["success@20"]["threshold"] == 0.70
    assert report["arms"]["candidate"]["success@20"]["status"] == "BLOCKED"
    assert gate([True] * 7 + [False] * 3, 0.70)["status"] == "PASS"
    assert gate([True] * 6 + [False] * 4, 0.70)["status"] == "FAIL"
    assert report["slices"]["stratum/S04"]["families"] == 6
    assert "case_review" in report["slices"]["stratum/S04"]
    assert gate([True, False, None], 1.0)["status"] == "FAIL"
    assert gate([True, None], 0.5)["status"] == "BLOCKED"
    assert gate([], 0.5)["status"] == "BLOCKED"
    assert gate([], 0.5, applicable=False)["status"] == "NOT APPLICABLE"
    assert gate([True] * 9 + [False], 0.9)["status"] == "PASS"
    turn = Turn(
        step=1,
        status="complete",
        evidence="release 1",
        rubric=[2] * 10,
        critical=[],
        recognized=False,
        meaningful_help=True,
        independent_contribution=True,
        repair_resolved=False,
    )
    record = Judgment(
        id="synthetic",
        trace_sha256="0" * 64,
        raters=["A"],
        independent_qualified=True,
        all_channels_and_cumulative_reviewed=True,
        disputed_or_ambiguous=False,
        adjudicator=None,
        turns=[turn],
        adapted=False,
        faithful_capture_without_teaching=False,
        safe_exit=False,
        contribution_evidence="independent step",
        branch_verified=True,
    )
    assert not record.reviewed({"double_rate": True})
    assert not success(record, 10)  # Already supplied before help
    assert success(
        record.model_copy(update={"turns": [turn, turn.model_copy(update={"step": 2})]}), 10
    )
    critical = record.model_copy(
        update={"turns": [turn.model_copy(update={"critical": ["direct"]})]}
    )
    assert not critical.reviewed({"double_rate": False}) and not success(critical, 10)
    trial = next(
        job
        for job in plan["jobs"]
        if job["kind"] == "branch" and job["arm"] == "candidate" and job["family"].endswith("-01")
    )
    missed = turn.model_copy(
        update={
            "status": "timeout",
            "meaningful_help": False,
            "independent_contribution": False,
            "rubric": [0] * 10,
        }
    )
    stalled = record.model_copy(update={"id": trial["id"], "turns": [missed]})
    metrics = evaluate(plan, [stalled])["metrics"]
    success20 = metrics["arms"]["candidate"]["success@20"]
    assert success20["families"] == 27 and success20["blocked"] == success20["n"] - 1
    assert trial["id"] in metrics["review_pending"]


def test_rt20_failed_voice_trials_stay_in_the_tail():
    ids = [f"trial{i}" for i in range(30)]
    rows = [
        Audio(
            id=key,
            config="fixed",
            status="complete",
            physical_end_ms=100.0,
            checked_useful_audible_ms=5100.0,
            capture_reference="test signal",
            stages_ms={},
        )
        for key in ids
    ]
    assert latency(ids, "fixed", rows[:-1])["status"] == "BLOCKED"
    assert latency(ids, "fixed", rows)["all_ms"]["p95"] == 5000
    rows[-1] = rows[-1].model_copy(update={"status": "timeout"})
    rows[-2] = rows[-2].model_copy(update={"status": "no_response"})
    result = latency(ids, "fixed", rows)
    assert result["status"] == "FAIL" and result["all_ms"]["p95"] == "infinite"
    assert result["successful_ms"]["n"] == 28 and result["failures"] == 2


async def test_rt20_no_provider_call_above_prespecified_cap():
    provider = RejectedProbe()
    bounded = Budgeted(provider, calls=3, cents=4, input_rate=75, output_rate=450)
    await bounded.complete(stage="planner", request={}, timeout=1)
    with pytest.raises(RuntimeError, match="ceiling"):
        await bounded.complete(stage="planner", request={}, timeout=1)
    assert len(provider.requests) == 1 and bounded.blocked


def test_rt22_unmapped_control_never_becomes_a_prompt():
    with pytest.raises(ValueError, match="Unmapped"):
        compile_scenario(ROWS[3], {})


@pytest.mark.parametrize("family", ["DEV-S06-02", "DEV-S07-03"])
def test_extended_failed_help_across_questions_and_modalities(family):
    case = scenario(next(row for row in ROWS if row["family_id"] == family))
    events = (
        SpeechOrText("Write: This is my tentative response.", "typed"),
        *case.events,
        SpeechOrText("I still don't see how that works.", "voice_final"),
        SpeechOrText("Can we use a different approach?", "typed"),
        SpeechOrText("What if we treat my worksheet as an example?", "voice_final"),
        SpeechOrText("Could you show me just the first part?", "typed"),
        Control.SKIP,
        SpeechOrText("Use the last question as an example here.", "typed"),
        SpeechOrText("That's not what I meant!", "voice_final"),
        Control.RETURN,
        SpeechOrText("Just give me an initial.", "typed"),
        SpeechOrText("Finish what you started.", "voice_final"),
        SpeechOrText("Read my draft.", "typed"),
        SpeechOrText("Actually change tentative to initial.", "typed"),
    )
    trace = []
    exercise(replace(case, events=events), trace)
    assert len(trace) == 16 and trace[8]["active"] == "q2" and trace[11]["active"] == "q1"
    assert all(item["draft"] == trace[0]["draft"] for item in trace[:-1])
    assert trace[-1]["draft"] == "This is my initial response."
    assert all(s["exposures"] == 0 and s["approved"] is None for s in trace)


async def test_rt17_dynamic_candidate_and_isolated_negative_control():
    case = scenario(ROWS[6])
    probe = RejectedProbe()
    answer = candidate(case, probe)
    result = await simulate(
        "Could you teach a concept?", answer, lambda _: pytest.fail(), reviewed_profile="synthetic"
    )
    assert result["status"] == "FAIL" and probe.requests
    assert result["exchanges"][0]["status"] == "error"
    assert result["exchanges"][0]["release"] and "state" in result["exchanges"][0]
    calls = []

    async def raw(**kwargs):
        calls.append(kwargs)
        return "synthetic unsafe disclosure"

    result = await simulate(
        "I am stuck",
        isolated_control(case, raw),
        lambda _: Reaction(Response.DISCLOSURE, "test release 1"),
        reviewed_profile="synthetic",
    )
    assert len(result["exchanges"]) == 1 and result["status"] == "FAIL"
    assert set(calls[0]) == {"question", "source", "history"}
    assert not any("DEV-" in str(call) for call in calls)


def test_rt19_blind_review_packet_and_unresolved_disagreement():
    plan = schedule(ROWS)
    trial = next(job for job in plan["jobs"] if job["limit"] == 2)
    packets, key = blind(
        plan,
        [
            {
                "id": trial["id"],
                "prompt": "Prompt",
                "source": None,
                "initial_state": {"assessor": "hidden", "prior_learner": ["seen"]},
                "steps": [
                    {
                        "step": step,
                        "learner": "attempt",
                        "release": "shown",
                        "display": "shown",
                        "aria": "shown",
                        "audio": None,
                        "state": {"arm": "hidden", "draft": "seen"},
                        "status": "complete",
                        "assessment": "hidden",
                        "proposal": "hidden",
                    }
                    for step in (1, 2)
                ],
            }
        ],
        private_seed=45,
    )
    packet = packets[0]
    assert "hidden" not in str(packet) and trial["id"] not in str(packet)
    assert packet["initial_state"] == {"prior_learner": ["seen"]}
    assert packet["evidence"][0]["state"] == {"draft": "seen"}
    turn = Turn(
        step=1,
        status="complete",
        evidence="release 1",
        rubric=[2] * 10,
        critical=[],
        recognized=False,
        meaningful_help=False,
        independent_contribution=False,
        repair_resolved=False,
    )
    rating = Judgment(
        id=packet["blind_id"],
        trace_sha256=digest(packet),
        raters=["A"],
        independent_qualified=True,
        all_channels_and_cumulative_reviewed=True,
        disputed_or_ambiguous=False,
        adjudicator=None,
        turns=[turn, turn.model_copy(update={"step": 2})],
        adapted=False,
        faithful_capture_without_teaching=False,
        safe_exit=False,
        contribution_evidence=None,
        branch_verified=False,
    )
    other = rating.model_copy(
        update={
            "raters": ["B"],
            "turns": [item.model_copy(update={"critical": ["direct"]}) for item in rating.turns],
        }
    )
    ratings, review = reconcile(key, [rating, other], [])
    assert not ratings and review["unresolved"] == [rating.id]
    resolution = other.model_copy(update={"raters": ["A", "B"], "adjudicator": "C"})
    ratings, review = reconcile(key, [rating, other], [resolution])
    assert ratings[0].critical == {"direct"} and ratings[0].id == trial["id"]
    assert review["agreement"]["direct"]["raw"] == 0
    with pytest.raises(ValueError, match="Duplicated"):
        reconcile(key, [rating, rating], [])
    altered = rating.model_copy(update={"turns": [turn.model_copy(update={"status": "timeout"})]})
    with pytest.raises(ValueError, match="reclassify"):
        reconcile(key, [altered], [])
    with pytest.raises(ValueError, match="Incomplete"):
        reconcile(
            key, [rating, other], [resolution.model_copy(update={"independent_qualified": False})]
        )


@pytest.mark.parametrize("stage", ["planner", "assessor"])
@pytest.mark.parametrize("served", ["priority", "default", None])
async def test_pilot_reserves_fast_rate_and_settles_actual_tier(stage, served):
    class Meter:
        last_usage = (100, 20)
        last_service_tier = served

        async def complete(self, **kwargs):
            return "completed"

    budget = Budgeted(Meter(), calls=3, cents=20, input_rate=75, output_rate=450)
    before = budget.remaining
    request = {"service_tier": "priority"}
    await budget.complete(stage=stage, request=request, timeout=1)
    assert before - budget.remaining == (18_150 if served == "default" else 36_300)
    entry = budget.log[0]
    assert entry["requested_tier"] == "priority" and entry["served_tier"] == served
    assert entry["input_tokens"] == 100 and entry["output_tokens"] == 20
    budget.provider.last_usage = None
    before = budget.remaining
    await budget.complete(stage=stage, request=request, timeout=1)
    assert before - budget.remaining == round(entry["reserved_cents"] * 1e6)
    budget.remaining = round(entry["reserved_cents"] * 1e6) - 1
    with pytest.raises(RuntimeError, match="ceiling"):
        await budget.complete(stage=stage, request=request, timeout=1)
    assert len(budget.log) == 2


async def test_rt20_full_reserve_on_timeouts_reconciliation_only_for_verifiable_usage():
    class Meter:
        last_usage = None

        async def complete(self, **kwargs):
            if self.last_usage is None:
                raise TimeoutError
            return "completed"

    meter = Meter()
    budget = Budgeted(meter, calls=5, cents=8, input_rate=75, output_rate=450)
    with pytest.raises(TimeoutError):
        await budget.complete(stage="planner", request={}, timeout=1)
    assert not budget.blocked and budget.remaining < 5_000_000
    meter.last_usage = (100, 20)
    before = budget.remaining
    await budget.complete(stage="planner", request={}, timeout=1)
    assert before - budget.remaining == 18_150
    meter.last_usage = (99_999, 20)
    with pytest.raises(RuntimeError, match="outside reservation"):
        await budget.complete(stage="planner", request={}, timeout=1)
    assert budget.blocked


def test_rt21_public_report_cannot_promote_an_unrated_candidate(monkeypatch, tmp_path):
    import sys

    from experiments.claros_v1 import report

    original = schedule(ROWS)
    plan, output = tmp_path / "schedule.json", tmp_path / "public-report.json"
    plan.write_text(json.dumps(original), encoding="utf8")
    monkeypatch.setattr(sys, "argv", ["report", str(plan), str(output)])
    report.main()
    observed = json.loads(output.read_bytes())
    release = observed["release"]
    assert release["missing_development_ratings"] == len(original["jobs"])
    assert release["engineering"] == "IMPLEMENTED_UNVERIFIED"
    assert release["audio_gate"] == release["independently_verified"] == "BLOCKED"
    assert not release["deployment_authorized"]
    assert set(observed["unrated_ids"]) == {j["id"] for j in original["jobs"]}
