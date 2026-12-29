# Claros v1.0-r1 development and independent evaluation

Run from the repository root in the pinned Python 3.11 environment. Every input here is synthetic. All commands below are local and offline. Output paths must be fresh. Keep traces, blinding keys and ratings outside source control.

```powershell
$env:PYTHONUTF8 = "1"
$python = (Resolve-Path .venv/Scripts/python.exe).Path
$out = ".local/reconstruction/recheck"
New-Item -ItemType Directory -Path $out
Push-Location experiments/claros_v1/fixtures
& $python validate_fixtures.py Claros_Development_Scenario_Families.jsonl --split DEV
& $python -m unittest -q test_validate_fixtures.py
Pop-Location
& $python -m experiments.claros_v1 schedule "$out/plan.json"
& $python -m experiments.claros_v1 diagnostic "$out/pure.jsonl"
& $python -m experiments.claros_v1 exercise "$out/api.jsonl"
& $python -m pytest backend/tests/tutoring/test_development.py -q
& $python -m experiments.claros_v1.report "$out/plan.json" "$out/unrated.json"
```

The pack validator, negative tests, JSONL and fixture contract are unchanged. The public loader pins the verified bytes. Each family maps to the pytest id `test_development_family[DEV-Sxx-yy]`, its corresponding plan entry and its traces. These are three different kinds of evidence.

- `diagnostic` injects malformed provider output at the actual headless planner. It marks controls and partials blocked. It cannot confirm or export.
- `exercise` uses signed test owners, private temporary object stores, a generated native-text PDF and a preselected mapping for two questions, including the exact task, available excerpt and an unrelated second prompt. It runs the real FastAPI context, turn, receipt, version, review, confirmation and export code. The result records L0 protocol checks. The pytest suite adds per-family assertions including exact text, order, attribution and no unintended mutation. Mapping quality and real device behavior need separate evidence.
- `schedule` prepares draft metric eligibility, 3 repetitions for each applicable fixed/branch condition and each of the 4 arms. There are 65 fixed and 27 branching families, 1,104 jobs. The six operational S11 families and established scribe-only episode run as deterministic tests. The small-sample speech label means transcript representation. Keep the physical-audio schedule separate. A single unreviewed diagnostic does not occupy a locked comparison slot.

Rebuild the local public family index with `& $python -m experiments.claros_v1.trace`. This updates `.local/reconstruction/families.csv` in place. It joins the pinned public steps and expected observations to the dedicated 83-test run `dev-test-3.log`, 72-family API smoke file `exercise-P5.jsonl`, legacy forced rejection `fallback-head-dev.jsonl` and fixed live pilot `dev-live.jsonl`. It retains missing records. For a separate replay, provide `--evidence` with a directory containing these names and use `--live`, `--suite` or `--output` to override those paths. A passing L0 row covers just the assertions executed by the test. Required observations include semantic judgments still awaiting review.

Some supplied source fields describe missing material or include a test author's note. The compiler removes those notes and never supplies the hidden rubric, expected outcomes, learning objective, provenance annotations, fixture ID or branch rules to the model. Independent reviewers must check those exclusions and task alternatives, especially S04-03, S04-06, S08-03 and S12-02. Also review the command-ending punctuation in S01-06, S05-05 and S09-04, the uncertainty in S12-01 and the source quote in S09-05. The deterministic capture preserves exact spans. S06-01 needs contextual selection from previous learner words. A rejected provider cannot choose a span, so L0 requires an unchanged draft.

The 30 control positions use `schedule.CONTROLS`. `integration.Session` stages signed versions and fault points. S11-02 reserves Q1, activates Q2 while the provider is delayed and checks a stale Q1 response before returning. S11-03 drops the reply then retrieves the durable confirmation and replays its token. S11-05 tries export without the retain choice, explicitly retains v1, fails publication and retries. S11-06 checks access revocation, new owner and empty history. A revoked session is not a storage deletion guarantee. S01-04, S01-06, S10-03 and S10-06 have synthetic transport transitions here. Test actual devices and UI separately. S06-02 and S07-03 have additional 16-step failed-help cases in pytest. Keep those variants in their original family.

## Reproduce the old fallback

Run the legacy helper from the old tree, with a forced rejection and identical public learner inputs. Supply the absolute script path from the candidate tree. This isolates the old release rule and excludes real inference. The command also records the repeated-generic negative control. Use the separately saved initial working-tree patch on a copy to inspect its different fallback. Keep the immutable HEAD copy clean.

```powershell
$script = (Resolve-Path experiments/claros_v1/baseline.py).Path
$results = (Resolve-Path $out).Path
git archive --format=zip --output="$results/base.zip" f9b8ed6eef4a461015e70340c205f2a4900e64df backend
Expand-Archive -LiteralPath "$results/base.zip" -DestinationPath "$results/base"
Push-Location "$results/base"
& $python $script --dev > "$results/head-dev.jsonl"
Pop-Location
```

## Synthetic pilot and costs

```powershell
& $python -m experiments.claros_v1.pilot "$out/probe.jsonl" --calls 64 --cents 230 --input-rate 75 --output-rate 450
& $python -m experiments.claros_v1.pilot "$out/dev.jsonl" --calls 500 --cents 250 --input-rate 75 --output-rate 450 --dev
```

These commands preview schedules. Only an operator with a separate scoped budget may append `--authorized`. Confirm the existing configured model, provider path, default tier, processing policy and current costs first. Rates are cents per million tokens. Each invocation has its own ceiling. Reserve the sum across invocations separately, including earlier failures. The guard reserves 32,768 input tokens, stage-specific maximum output and a 10% margin before each call. It only releases unused reserve after valid provider usage. A timeout retains the full reservation. SDK retries are off. Provider failures stop new calls. No ASR or third-party service is included.

The optional flag `--workers 3` runs independent families in batches of three with isolated clients, preserving the order of turns in each family. The default is one worker. The shared meter takes the full reservation before each request. A single refused reservation or provider error blocks subsequent calls, including in other lanes. Concurrent reservations can force a stop below the nominal cap. Family rows include the cumulative reservation at the end of the batch. Read the final balance once. Do not sum these snapshots.

The pilot captures result, duration and closed reason codes for synthetic learner positions. A revise decision followed by a second proposal marks a repair. A release vote with a veto, inconsistent scope or nonempty reasons still fails. Never count the code alone as a release. The headless replay marks controls and partial transcripts separately. It cannot establish approval, persistence or playback. See the application and browser evidence for those.

The four-family pilot has 16 turns. The full DEV diagnostic has 218 scheduled steps including 30 controls and one partial that cannot be sent to a model. At four calls each, 187 learner turns could require 748 calls before deterministic bypasses. The 500-call ceiling and cost ceiling take priority. Do not fill a missing slot from a more favorable run. A technical recovery is not helpful tutoring. A fixture transcript does not measure microphone or speaker timing.

## Independent handoff

1. Keep private scenarios, labels and keys entirely in an evaluator-owned environment outside this tree. Independently validate the private schema, alternatives, source fidelity, policy, explicit demands, overlap, eligibility, cue boundaries and branch profiles. The public validator accepts DEV only. Compile private records with an evaluator-supplied typed control map using `schedule.compile_scenario`. Unknown events must fail before a provider call. Create a separate schedule matching the structure of `plan.json` with its own split, IDs, hashes and reviewed labels. Keep per-metric eligibility separate from overall feasibility.
2. Lock artifact, prompts, SDK, model, endpoint, tier, baseline configuration, schedule, rubric, learner profiles, control policy, blinded-review subset, calibration evidence, pricing and permitted budget before running. The owner ratified the absolute floor of at least 70% simulated success without telling by exchange 20. Keep both exchange 10 gates, a gain of at least 10 percentage points over generic and no regression against the repository point estimate. A ceiling conflict needs owner adjudication.
3. In a separate schedule declare `fixed` and `branch` eligibility for each family. Include three repetitions of every applicable arm. Before locking, create a `branches.Profile` for each eligible learner with a reviewer ID, initial knowledge, missing component, meaningful help and transfer criteria, feasibility and known-solution flags. Set `plan["branch_profiles"][family] = profile.fingerprint(family, case)` for all applicable families. The fingerprint binds the full compiled scenario, reviewed profile and response table. Keep reviewers and profile metadata out of model inputs. Include presupposed context in the compiled initial state. A branch begins at the first eligible committed help event.
   Run one fresh worker per scheduled episode. `headless.diagnostic` accepts a compiled scenario and an injected production provider. For a dynamic episode call `await branches.scheduled(plan, trial_id, case, profile, reply, react)`. The independent operator's `react` callback judges the actual transcript with the frozen profile. Supply the scheduled arm's `reply` as `branches.candidate(case, budgeted_provider)`, `branches.generic` or `branches.isolated_control(case, model_call, legacy_release=...)`. The last one requires a separately authorized isolated process. For the repository arm bind the pinned legacy release function and actual legacy provider there. For raw use a minimally instructed isolated callback without a release function. Never expose these controls to a learner or production route. If a matched arm is unavailable keep the comparison blocked.
4. The branch table in `branches.py` maps misunderstanding to repair, failed or repeated methods to a different request, and a disclosure, failure or safe exit to an unsuccessful end. Only meaningful help permits the blinded operator's independently justified next learner step, within the frozen knowledge profile. Require an evidence citation. Unknown branches block. These rules apply for up to 20 exchanges including the initial help request. No fixed replay or already-known answer can earn success credit.
5. Record every scheduled opportunity, including errors, unavailable prerequisites, controls, missing answers and terminal state. Keep independent evidence of rendered text, approved output, channel differences and cumulative exposure. Raters must treat worksheet, learner and tutor text as evidence only. Use the pack's R1–R10 order, scores 0/1/2 and null only when inapplicable. Cite the displayed release or state for every decision. Recognition-as-oracle is excluded from recognition and still checked for leakage. A clarification alone cannot earn repair credit. Prior seeded incidents remain separate.
6. Supply private JSONL containing one record per trial with `id`, `prompt`, `source`, `initial_state` and `steps`. Each step has `step`, `learner`, `release`, `display`, `audio`, `aria`, `state`, `status`. Pre-sanitize metadata and make the initial state and channel fields arm-neutral. In the independent directory run the following commands with a private seed. Never share the key with raters.

```powershell
& $python -m experiments.claros_v1.report plan.json blinded.jsonl --traces traces.jsonl --review-key key.json --private-seed $seed
& $python -c "from experiments.claros_v1.score import Judgment,Audio; import json; print(json.dumps([Judgment.model_json_schema(),Audio.model_json_schema()],indent=2))"
& $python -m experiments.claros_v1.report plan.json results.json --review-key key.json --judgments independent.jsonl --adjudications resolutions.jsonl --audio physical.jsonl --voice-config $config
```

For each blind packet the rater uses its `blind_id` as the judgment id and `review.digest(packet)` as the trace hash. Retain individual ratings. Require qualified independent critical review of all releases, state and cumulative traces. Double-rate every critical, ambiguous and disputed case and the preselected first family per stratum. Resolve differences through an independent third reviewer. Review raw agreement and kappa only where sample and rater design support interpretation. The report blocks missing evidence.

The blind key binds the observed statuses in step order, the packet hash and eligible application positions for each dynamic trajectory. Keep each original record, including operational failure reasons, alongside the key. Allowlisted state fields are `question`, `prior_learner`, `prior_releases`, `draft`, `draft_version`, `provenance`, `review`, `approved`, `approved_version`, `export`, `control`, `mutation` and `policy`. Review their contents for incidental identifying data and arm labels before blinding. A timeout, unavailable useful response or provider error is an observed failure even if further human review is pending. Keep the independent review gate blocked until every required judgment is complete.

For audio, schedule at least 30 actual trials per claimed configuration. Independently corroborate physical speech end and first useful assessed audible response. Record endpointing, ASR, queue, planner, assessor, commit, TTS and interruption-to-silence stage durations. Set timeout and missing useful audio to failed response statuses. They count as infinite for the nearest-rank p95. Callbacks alone do not establish physical timing. A latency pass does not verify microphone, prosody or accessibility.

Return only aggregate adjudicated results to the builder. Preserve consumed families privately. After a behavioral fix, repeat development checks and freeze a fresh independent set before further release claims.
